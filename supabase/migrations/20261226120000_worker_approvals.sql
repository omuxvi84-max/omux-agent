-- Worker execution approvals are additive to the existing memory approval flow.
-- A user can approve only an owner-scoped pending row. The worker, not the
-- client, performs the operation after this row reaches status = 'approved'.
begin;

create index if not exists approvals_worker_queue_idx
  on public.approvals (status, tool_id, decided_at);

-- The browser may propose memory only. Worker requests are created by the
-- gateway's service role, so a client cannot forge an executable approval.
drop policy if exists approvals_insert_own on public.approvals;
create policy approvals_insert_own on public.approvals for insert to authenticated
  with check (
    user_id = (select auth.uid()) and status = 'pending' and decision is null
    and tool_id = 'save_memory'
  );

alter table public.approvals add column if not exists worker_claimed_by text;
alter table public.approvals add column if not exists worker_lease_until timestamptz;
alter table public.approvals add column if not exists expires_at timestamptz;

-- Service-role-only atomic lease. SKIP LOCKED makes concurrent workers claim
-- different rows; the short lease lets a crashed worker's request be retried.
create or replace function public.claim_worker_approval(worker_id text)
returns setof public.approvals language plpgsql security definer set search_path = '' as $$
declare
  claimed public.approvals;
begin
  if worker_id is null or worker_id !~ '^[a-zA-Z0-9_-]{1,80}$' then
    raise exception 'Invalid worker id';
  end if;
  update public.approvals as target
  set worker_claimed_by = worker_id, worker_lease_until = now() + interval '5 minutes'
  where target.id = (
    select candidate.id from public.approvals as candidate
    where candidate.status = 'approved'
      and candidate.input ->> 'runtime' = 'worker'
      and candidate.tool_id in (
        'worker_shell', 'worker_python', 'worker_node', 'worker_files', 'worker_git',
        'worker_process', 'worker_orchestrate', 'browser_automation', 'android_execute', 'mcp_call'
      )
      and (candidate.worker_lease_until is null or candidate.worker_lease_until <= now())
      and candidate.expires_at > now()
    order by candidate.decided_at
    for update skip locked
    limit 1
  )
  returning target.* into claimed;
  if found then return next claimed; end if;
  return;
end $$;

revoke all on function public.claim_worker_approval(text) from public, anon, authenticated;
grant execute on function public.claim_worker_approval(text) to service_role;

-- Keep a claimed row leased while its execution is running. A crashed worker
-- stops renewing and another worker can claim it after the five-minute lease.
create or replace function public.renew_worker_approval(approval_id uuid, worker_id text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if worker_id is null or worker_id !~ '^[a-zA-Z0-9_-]{1,80}$' then
    raise exception 'Invalid worker id';
  end if;
  update public.approvals as target
  set worker_lease_until = now() + interval '5 minutes'
  where target.id = approval_id and target.worker_claimed_by = worker_id
    and target.status = 'approved' and target.worker_lease_until > now();
  return found;
end $$;

revoke all on function public.renew_worker_approval(uuid, text) from public, anon, authenticated;
grant execute on function public.renew_worker_approval(uuid, text) to service_role;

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

  if item.tool_id = 'save_memory' then
    content := left(trim(coalesce(item.input ->> 'content', '')), 2000);
    if content = '' then raise exception 'Nothing to remember'; end if;
    insert into public.memories (user_id, content, memory_value)
    values (item.user_id, content, content);
    update public.approvals
    set status = 'completed', decision = 'approved', decided_at = now(), result = 'Saved to memory'
    where id = item.id;
    return 'completed';
  end if;

  if item.tool_id in (
    'worker_shell', 'worker_python', 'worker_node', 'worker_files', 'worker_git',
    'worker_process', 'worker_orchestrate', 'browser_automation', 'android_execute', 'mcp_call'
  ) and coalesce(item.input ->> 'runtime', '') = 'worker' then
    if item.expires_at is null or item.expires_at <= now() then
      update public.approvals
      set status = 'rejected', decision = 'rejected', decided_at = now(), result = 'Approval expired'
      where id = item.id;
      return 'expired';
    end if;
    update public.approvals
    set status = 'approved', decision = 'approved', decided_at = now(), result = 'Waiting for execution worker'
    where id = item.id;
    return 'approved';
  end if;

  raise exception 'Unsupported action: %', item.tool_id;
end $$;

revoke all on function public.resolve_approval(uuid, boolean) from public, anon;
grant execute on function public.resolve_approval(uuid, boolean) to authenticated;

-- Requeue only an owner's approved worker row whose lease is no longer live.
-- An active worker keeps the row; the client cannot steal or duplicate it.
create or replace function public.resume_worker_approval(approval_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  item public.approvals;
begin
  select * into item from public.approvals
  where id = approval_id and user_id = (select auth.uid()) and status = 'approved'
  for update;
  if not found then raise exception 'This worker request is not awaiting execution'; end if;
  if coalesce(item.input ->> 'runtime', '') <> 'worker'
    or item.tool_id not in (
      'worker_shell', 'worker_python', 'worker_node', 'worker_files', 'worker_git',
      'worker_process', 'worker_orchestrate', 'browser_automation', 'android_execute', 'mcp_call'
    ) then
    raise exception 'Unsupported worker request';
  end if;
  if item.expires_at is null or item.expires_at <= now() then
    raise exception 'This approval has expired';
  end if;
  if item.worker_lease_until is not null and item.worker_lease_until > now()
    and item.worker_claimed_by is not null then
    raise exception 'A worker lease is still active';
  end if;
  update public.approvals
  set worker_claimed_by = null, worker_lease_until = null,
      result = 'Waiting for execution worker', decided_at = now()
  where id = item.id;
  return 'queued';
end $$;

revoke all on function public.resume_worker_approval(uuid) from public, anon;
grant execute on function public.resume_worker_approval(uuid) to authenticated;

-- The client uses this for approval cards; RLS still limits rows to their owner.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'approvals') then
    alter publication supabase_realtime add table public.approvals;
  end if;
end $$;

commit;
