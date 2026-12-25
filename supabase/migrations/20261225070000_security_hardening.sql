-- Security hardening for Muxi. Additive and safe to run after
-- 20261223210000_muxi_agent_backend.sql.
--
-- Goals: deterministic row-level security on every user table, no anonymous
-- table access, no client-side approval tampering, bounded rate-limit input,
-- and a private, size-limited file bucket.

begin;

-- 1. Row-level security on every application table. Policies are rebuilt below
--    so an unknown permissive legacy policy cannot widen access.
alter table public.profiles enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.memories enable row level security;
alter table public.agents enable row level security;
alter table public.tasks enable row level security;
alter table public.approvals enable row level security;
alter table public.stored_files enable row level security;
alter table public.preferences enable row level security;
alter table public.model_usage enable row level security;
alter table public.api_rate_limits enable row level security;
alter table public.audit_logs enable row level security;

-- Remove anonymous table privileges entirely. Signed-in users use the
-- `authenticated` role; auth endpoints do not read these tables as `anon`.
revoke all on table public.profiles, public.conversations, public.messages,
  public.memories, public.agents, public.tasks, public.approvals,
  public.stored_files, public.preferences, public.model_usage,
  public.api_rate_limits, public.audit_logs from anon;

-- Least-privilege table grants for signed-in users. RLS still filters rows.
revoke all on table public.profiles, public.conversations, public.messages,
  public.memories, public.agents, public.tasks, public.approvals,
  public.stored_files, public.preferences, public.model_usage,
  public.api_rate_limits, public.audit_logs from authenticated;
grant select, insert, update, delete on table public.profiles to authenticated;
grant select, insert, update, delete on table public.conversations to authenticated;
grant select, insert, update, delete on table public.messages to authenticated;
grant select, insert, update, delete on table public.memories to authenticated;
grant select, insert, update, delete on table public.agents to authenticated;
grant select, insert, update, delete on table public.tasks to authenticated;
grant select, insert on table public.approvals to authenticated;
grant select, insert, update, delete on table public.stored_files to authenticated;
grant select, insert, update, delete on table public.preferences to authenticated;
grant select, insert on table public.model_usage to authenticated;

-- Drop every existing policy on the managed tables, including any legacy
-- permissive policies whose names are not known to this migration.
do $$
declare p record;
begin
  for p in
    select tablename, policyname from pg_policies
    where schemaname = 'public'
      and tablename = any (array[
        'profiles', 'conversations', 'messages', 'memories', 'agents', 'tasks',
        'approvals', 'stored_files', 'preferences', 'model_usage',
        'api_rate_limits', 'audit_logs'
      ])
  loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

-- 2. Canonical owner-only policies. Every write checks both the row owner and
--    the parent conversation so a row cannot be moved to another account.
create policy profiles_select_own on public.profiles for select to authenticated
  using (user_id = (select auth.uid()));
create policy profiles_insert_own on public.profiles for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy profiles_update_own on public.profiles for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy profiles_delete_own on public.profiles for delete to authenticated
  using (user_id = (select auth.uid()));

create policy conversations_select_own on public.conversations for select to authenticated
  using (user_id = (select auth.uid()));
create policy conversations_insert_own on public.conversations for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy conversations_update_own on public.conversations for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy conversations_delete_own on public.conversations for delete to authenticated
  using (user_id = (select auth.uid()));

create policy messages_select_own on public.messages for select to authenticated
  using (
    user_id = (select auth.uid())
    and exists (select 1 from public.conversations c where c.id = conversation_id and c.user_id = (select auth.uid()))
  );
-- Clients may write user/assistant turns only; `system` is reserved for the gateway prompt.
create policy messages_insert_own on public.messages for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and role in ('user', 'assistant')
    and status in ('streaming', 'complete', 'error')
    and exists (select 1 from public.conversations c where c.id = conversation_id and c.user_id = (select auth.uid()))
  );
create policy messages_update_own on public.messages for update to authenticated
  using (
    user_id = (select auth.uid())
    and exists (select 1 from public.conversations c where c.id = conversation_id and c.user_id = (select auth.uid()))
  )
  with check (
    user_id = (select auth.uid())
    and role in ('user', 'assistant')
    and status in ('streaming', 'complete', 'error')
    and exists (select 1 from public.conversations c where c.id = conversation_id and c.user_id = (select auth.uid()))
  );
create policy messages_delete_own on public.messages for delete to authenticated
  using (
    user_id = (select auth.uid())
    and exists (select 1 from public.conversations c where c.id = conversation_id and c.user_id = (select auth.uid()))
  );

create policy memories_select_own on public.memories for select to authenticated
  using (user_id = (select auth.uid()));
create policy memories_insert_own on public.memories for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy memories_update_own on public.memories for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy memories_delete_own on public.memories for delete to authenticated
  using (user_id = (select auth.uid()));

create policy agents_select_own on public.agents for select to authenticated
  using (user_id = (select auth.uid()));
create policy agents_insert_own on public.agents for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy agents_update_own on public.agents for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy agents_delete_own on public.agents for delete to authenticated
  using (user_id = (select auth.uid()));

create policy tasks_select_own on public.tasks for select to authenticated
  using (user_id = (select auth.uid()));
create policy tasks_insert_own on public.tasks for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy tasks_update_own on public.tasks for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy tasks_delete_own on public.tasks for delete to authenticated
  using (user_id = (select auth.uid()));

-- Approvals are created pending by the gateway and resolved only through
-- resolve_approval(); clients cannot update or delete approval state directly.
create policy approvals_select_own on public.approvals for select to authenticated
  using (user_id = (select auth.uid()));
create policy approvals_insert_own on public.approvals for insert to authenticated
  with check (user_id = (select auth.uid()) and status = 'pending' and decision is null);

create policy stored_files_select_own on public.stored_files for select to authenticated
  using (owner_id = (select auth.uid()));
create policy stored_files_insert_own on public.stored_files for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy stored_files_update_own on public.stored_files for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy stored_files_delete_own on public.stored_files for delete to authenticated
  using (owner_id = (select auth.uid()));

create policy preferences_select_own on public.preferences for select to authenticated
  using (user_id = (select auth.uid()));
create policy preferences_insert_own on public.preferences for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy preferences_update_own on public.preferences for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy preferences_delete_own on public.preferences for delete to authenticated
  using (user_id = (select auth.uid()));

-- Usage rows are append-only for users; account deletion cascades them away.
create policy model_usage_select_own on public.model_usage for select to authenticated
  using (user_id = (select auth.uid()));
create policy model_usage_insert_own on public.model_usage for insert to authenticated
  with check (user_id = (select auth.uid()));

-- api_rate_limits and audit_logs intentionally have no policies and no grants
-- to anon/authenticated: they are reached only by security-definer functions
-- and the service role.

-- 3. Approval execution: security definer so approval rows stay read-only to
--    clients, with an explicit owner + pending check and bounded input.
create or replace function public.resolve_approval(approval_id uuid, approve boolean)
returns text language plpgsql security definer set search_path = '' as $$
declare
  item public.approvals;
  content text;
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
  content := left(trim(coalesce(item.input ->> 'content', '')), 2000);
  if content = '' then raise exception 'Nothing to remember'; end if;
  insert into public.memories (user_id, content, memory_value)
  values (item.user_id, content, content);
  update public.approvals
  set status = 'completed', decision = 'approved', decided_at = now(), result = 'Saved to memory'
  where id = item.id;
  return 'completed';
end $$;
revoke all on function public.resolve_approval(uuid, boolean) from public, anon;
grant execute on function public.resolve_approval(uuid, boolean) to authenticated;

-- 4. Rate limits: validate caller input, bound bucket names, and prune old
--    windows for the caller so the table cannot grow without limit.
create or replace function public.consume_rate_limit(bucket_name text, max_per_minute integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  win timestamptz := date_trunc('minute', now());
  total integer;
begin
  if uid is null then return false; end if;
  if bucket_name is null or char_length(bucket_name) not between 1 and 40 then
    raise exception 'Invalid rate-limit bucket';
  end if;
  if max_per_minute is null or max_per_minute < 1 or max_per_minute > 600 then
    raise exception 'Invalid rate limit';
  end if;
  delete from public.api_rate_limits where user_id = uid and window_start < win - interval '1 day';
  insert into public.api_rate_limits as r (user_id, bucket, window_start, request_count)
  values (uid, bucket_name, win, 1)
  on conflict (user_id, bucket) do update
  set request_count = case when r.window_start = win then r.request_count + 1 else 1 end, window_start = win
  returning request_count into total;
  return total <= max_per_minute;
end $$;
revoke all on function public.consume_rate_limit(text, integer) from public, anon;
grant execute on function public.consume_rate_limit(text, integer) to authenticated;
revoke all on table public.api_rate_limits from public, anon, authenticated;

-- 5. Private file bucket: never public, capped at the 12 MB client limit.
update storage.buckets
set public = false, file_size_limit = 12582912
where id = 'omux-user-files';

commit;
