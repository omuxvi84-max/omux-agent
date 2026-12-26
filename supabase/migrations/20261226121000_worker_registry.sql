-- Shared worker registration/discovery. Only the worker service role can read
-- or write this table; browser users never receive worker credentials or a
-- client-accessible registry.
begin;

create table if not exists public.worker_registrations (
  principal uuid not null references auth.users(id) on delete cascade,
  worker_id text not null check (worker_id ~ '^[a-zA-Z0-9_-]{1,80}$'),
  capabilities jsonb not null default '[]'::jsonb,
  registered_at timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  primary key (principal, worker_id)
);

alter table public.worker_registrations enable row level security;
revoke all on table public.worker_registrations from anon, authenticated;
grant select, insert, update, delete on table public.worker_registrations to service_role;

create or replace function public.register_worker(
  p_principal uuid, p_worker_id text, p_capabilities jsonb
) returns public.worker_registrations language plpgsql security definer set search_path = '' as $$
declare
  registered public.worker_registrations;
begin
  if p_principal is null or p_worker_id is null or p_worker_id !~ '^[a-zA-Z0-9_-]{1,80}$'
    or p_capabilities is null or jsonb_typeof(p_capabilities) <> 'array'
    or jsonb_array_length(p_capabilities) > 100 then
    raise exception 'Invalid worker registration';
  end if;
  insert into public.worker_registrations (principal, worker_id, capabilities, last_seen)
  values (p_principal, p_worker_id, p_capabilities, now())
  on conflict (principal, worker_id) do update
  set capabilities = excluded.capabilities, last_seen = now()
  returning * into registered;
  return registered;
end $$;

revoke all on function public.register_worker(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.register_worker(uuid, text, jsonb) to service_role;

-- No client policies are created. Service-role PostgREST access is the only
-- path used by workers/registry.ts.
commit;
