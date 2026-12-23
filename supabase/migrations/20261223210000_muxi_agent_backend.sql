-- Muxi agent backend. Additive: keeps existing accounts, chats and agents.

-- 1. Deterministic chat order. created_at can tie or arrive out of order, so
--    every message gets a server-assigned, client-unspoofable sequence number.
alter table public.messages add column if not exists seq bigint;
alter table public.messages disable trigger user;
update public.messages m
set seq = o.rn
from (
  select id, row_number() over (
    order by created_at, case role when 'system' then 0 when 'user' then 1 else 2 end, id
  ) as rn
  from public.messages
) o
where o.id = m.id;
alter table public.messages enable trigger user;
alter table public.messages alter column seq set not null;
alter table public.messages alter column seq add generated always as identity;
select setval(
  pg_get_serial_sequence('public.messages', 'seq'),
  coalesce((select max(seq) from public.messages), 0) + 1,
  false
);
create index if not exists messages_conversation_seq_idx on public.messages (conversation_id, seq desc);

-- 2. A message may only be written into a conversation its author owns.
drop policy if exists messages_insert_own on public.messages;
create policy messages_insert_own on public.messages for insert to authenticated
with check (
  user_id = (select auth.uid())
  and exists (
    select 1 from public.conversations c
    where c.id = conversation_id and c.user_id = (select auth.uid())
  )
);

-- 3. Tasks were read-only for their owner.
drop policy if exists tasks_insert_own on public.tasks;
create policy tasks_insert_own on public.tasks for insert to authenticated
with check (user_id = (select auth.uid()));
drop policy if exists tasks_update_own on public.tasks;
create policy tasks_update_own on public.tasks for update to authenticated
using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists tasks_delete_own on public.tasks;
create policy tasks_delete_own on public.tasks for delete to authenticated
using (user_id = (select auth.uid()));

-- 4. Free-form memories: legacy key/value columns get defaults so a note only needs content.
alter table public.memories alter column memory_key set default ('note-' || gen_random_uuid()::text);
alter table public.memories alter column memory_value set default '';

-- 5. Approving a proposal and carrying it out happen in one transaction.
create or replace function public.resolve_approval(approval_id uuid, approve boolean)
returns text language plpgsql security invoker set search_path = '' as $$
declare item public.approvals;
begin
  select * into item from public.approvals
  where id = approval_id and user_id = (select auth.uid()) and status = 'pending'
  for update;
  if not found then raise exception 'This request was already resolved'; end if;
  if not approve then
    update public.approvals set status = 'rejected', decision = 'rejected', decided_at = now() where id = item.id;
    return 'rejected';
  end if;
  if item.tool_id <> 'save_memory' then raise exception 'Unsupported action: %', item.tool_id; end if;
  insert into public.memories (user_id, content, memory_value)
  values (item.user_id, left(item.input ->> 'content', 2000), left(item.input ->> 'content', 2000));
  update public.approvals
  set status = 'completed', decision = 'approved', decided_at = now(), result = 'Saved to memory'
  where id = item.id;
  return 'completed';
end $$;
revoke all on function public.resolve_approval(uuid, boolean) from public, anon;
grant execute on function public.resolve_approval(uuid, boolean) to authenticated;

-- 6. Per-user rate limit. Sign-up is open, so provider quota needs a guard.
create table if not exists public.api_rate_limits (
  user_id uuid not null references auth.users(id) on delete cascade,
  bucket text not null check (char_length(bucket) between 1 and 40),
  window_start timestamptz not null,
  request_count integer not null check (request_count > 0),
  primary key (user_id, bucket)
);
alter table public.api_rate_limits enable row level security;
create or replace function public.consume_rate_limit(bucket_name text, max_per_minute integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); win timestamptz := date_trunc('minute', now()); total integer;
begin
  if uid is null then return false; end if;
  insert into public.api_rate_limits as r (user_id, bucket, window_start, request_count)
  values (uid, bucket_name, win, 1)
  on conflict (user_id, bucket) do update
  set request_count = case when r.window_start = win then r.request_count + 1 else 1 end, window_start = win
  returning request_count into total;
  return total <= max_per_minute;
end $$;
revoke all on function public.consume_rate_limit(text, integer) from public, anon;
grant execute on function public.consume_rate_limit(text, integer) to authenticated;

-- 7. Every account starts with the standard agents.
create or replace function public.seed_default_agents(target uuid)
returns void language sql security definer set search_path = '' as $$
  insert into public.agents (user_id, name, description, instructions, icon, is_default)
  select target, v.name, v.description, v.instructions, v.icon, v.is_default
  from (values
    ('Muxi Core', 'Your everyday all-round assistant', 'You are Muxi Core, a helpful general assistant. Be warm, clear and concise.', '✦', true),
    ('Writer', 'Emails, essays and polished prose', 'You are a professional writing assistant. Polish structure, tone and clarity.', '✍️', false),
    ('Planner', 'Days, trips and projects, organised', 'You are a meticulous planner. Break goals into concrete steps with timings.', '🗓️', false),
    ('Researcher', 'Deep, sourced answers to hard questions', 'You are a research assistant. Prefer evidence, cite sources when given, and flag uncertainty.', '🔎', false),
    ('Coder', 'Code, debugging and clear explanations', 'You are a senior software engineer. Write clean, idiomatic code and explain trade-offs briefly.', '💻', false)
  ) as v(name, description, instructions, icon, is_default)
  where not exists (select 1 from public.agents a where a.user_id = target);
$$;
revoke all on function public.seed_default_agents(uuid) from public, anon, authenticated;

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (user_id, display_name)
  values (new.id, coalesce(nullif(new.raw_user_meta_data ->> 'full_name', ''), split_part(coalesce(new.email, ''), '@', 1)))
  on conflict do nothing;
  perform public.seed_default_agents(new.id);
  return new;
end $$;
select public.seed_default_agents(id) from auth.users;

-- 8. Realtime for files; plain-text formats the agent can read.
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'stored_files') then
    alter publication supabase_realtime add table public.stored_files;
  end if;
end $$;
update storage.buckets
set allowed_mime_types = array['image/jpeg','image/png','image/webp','application/pdf','text/plain','text/markdown','text/csv','application/json']
where id = 'omux-user-files';
