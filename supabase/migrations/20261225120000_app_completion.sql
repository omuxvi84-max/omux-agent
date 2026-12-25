-- App completion: notifications, support tickets, richer profiles and avatars.
-- Additive and safe to run after 20261225073000_google_integrations.sql.

begin;

-- 1. Profile fields used by the profile management screen.
alter table public.profiles add column if not exists avatar_url text;
alter table public.profiles add column if not exists bio text not null default '';
alter table public.profiles add column if not exists timezone text not null default '';
alter table public.profiles add column if not exists locale text not null default 'en';
alter table public.profiles add column if not exists onboarded_at timestamptz;
create unique index if not exists profiles_username_unique
  on public.profiles (lower(username)) where username is not null;

-- 2. Notifications. Written by security-definer triggers and the gateway;
--    the owner can read, mark read and delete their own rows.
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null default 'system' check (char_length(type) between 1 and 40),
  title text not null check (char_length(title) between 1 and 160),
  body text not null default '' check (char_length(body) <= 2000),
  data jsonb not null default '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists notifications_user_created_idx
  on public.notifications (user_id, created_at desc);
create index if not exists notifications_unread_idx
  on public.notifications (user_id) where read_at is null;

alter table public.notifications enable row level security;
revoke all on table public.notifications from public, anon, authenticated;
grant select, insert, update, delete on table public.notifications to authenticated;

drop policy if exists notifications_select_own on public.notifications;
create policy notifications_select_own on public.notifications for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists notifications_insert_own on public.notifications;
create policy notifications_insert_own on public.notifications for insert to authenticated
  with check (user_id = (select auth.uid()));
drop policy if exists notifications_update_own on public.notifications;
create policy notifications_update_own on public.notifications for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists notifications_delete_own on public.notifications;
create policy notifications_delete_own on public.notifications for delete to authenticated
  using (user_id = (select auth.uid()));

-- 3. Support tickets. The owner can open and read their own tickets; status is
--    changed by the service role only.
create table if not exists public.support_tickets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  subject text not null check (char_length(subject) between 1 and 160),
  category text not null default 'general'
    check (category in ('general', 'bug', 'account', 'billing', 'privacy', 'feature')),
  message text not null check (char_length(message) between 1 and 4000),
  status text not null default 'open'
    check (status in ('open', 'in_progress', 'resolved', 'closed')),
  priority text not null default 'normal'
    check (priority in ('low', 'normal', 'high')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists support_tickets_user_created_idx
  on public.support_tickets (user_id, created_at desc);

alter table public.support_tickets enable row level security;
revoke all on table public.support_tickets from public, anon, authenticated;
grant select, insert on table public.support_tickets to authenticated;

drop policy if exists support_tickets_select_own on public.support_tickets;
create policy support_tickets_select_own on public.support_tickets for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists support_tickets_insert_own on public.support_tickets;
create policy support_tickets_insert_own on public.support_tickets for insert to authenticated
  with check (user_id = (select auth.uid()));

drop trigger if exists support_tickets_set_updated_at on public.support_tickets;
create trigger support_tickets_set_updated_at
  before update on public.support_tickets
  for each row execute function public.set_updated_at();

-- 4. Internal helper for creating a notification for one user.
create or replace function public.notify_user(
  target uuid, kind text, title text, body text default '', payload jsonb default '{}'::jsonb
) returns uuid language plpgsql security definer set search_path = '' as $$
declare created uuid;
begin
  if target is null then return null; end if;
  insert into public.notifications (user_id, type, title, body, data)
  values (
    target,
    left(coalesce(kind, 'system'), 40),
    left(coalesce(title, 'Notification'), 160),
    left(coalesce(body, ''), 2000),
    coalesce(payload, '{}'::jsonb)
  )
  returning notifications.id into created;
  return created;
end $$;
revoke all on function public.notify_user(uuid, text, text, text, jsonb) from public, anon, authenticated;

-- 5. A permission request from Muxi raises a notification.
create or replace function public.notify_on_approval()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.notify_user(
    new.user_id,
    'approval',
    'Muxi is asking for permission',
    coalesce(new.summary, 'A new request is waiting for your decision.'),
    jsonb_build_object('approval_id', new.id, 'tool_id', new.tool_id)
  );
  return new;
end $$;
drop trigger if exists approvals_notify on public.approvals;
create trigger approvals_notify
  after insert on public.approvals
  for each row execute function public.notify_on_approval();

-- 6. New accounts get a welcome notification and the standard agents.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (user_id, display_name)
  values (new.id, coalesce(nullif(new.raw_user_meta_data ->> 'full_name', ''), split_part(coalesce(new.email, ''), '@', 1)))
  on conflict do nothing;
  perform public.seed_default_agents(new.id);
  perform public.notify_user(
    new.id,
    'welcome',
    'Welcome to Muxi',
    'Your personal AI assistant is ready. Start a chat, or open Settings to make Muxi yours.',
    '{}'::jsonb
  );
  return new;
end $$;

-- 7. Realtime for the notification bell.
do $$ begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications'
  ) then
    alter publication supabase_realtime add table public.notifications;
  end if;
end $$;

-- 8. Public avatar bucket, owner-writable under their own folder.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('omux-avatars', 'omux-avatars', true, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = true, file_size_limit = 2097152,
      allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

drop policy if exists avatars_read on storage.objects;
create policy avatars_read on storage.objects for select to public
  using (bucket_id = 'omux-avatars');
drop policy if exists avatars_insert on storage.objects;
create policy avatars_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'omux-avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists avatars_update on storage.objects;
create policy avatars_update on storage.objects for update to authenticated
  using (bucket_id = 'omux-avatars' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'omux-avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists avatars_delete on storage.objects;
create policy avatars_delete on storage.objects for delete to authenticated
  using (bucket_id = 'omux-avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

commit;
