-- Scheduled background jobs Muxi can create, run and upgrade for each user.

begin;

create table if not exists public.scheduled_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 160),
  prompt text not null check (char_length(prompt) between 1 and 4000),
  schedule text not null check (schedule in ('hourly', 'daily', 'weekly')),
  hour smallint not null default 8 check (hour between 0 and 23),
  minute smallint not null default 0 check (minute between 0 and 59),
  timezone text not null default 'UTC' check (char_length(timezone) between 1 and 60),
  enabled boolean not null default true,
  last_run_at timestamptz,
  next_run_at timestamptz not null default now(),
  last_status text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists scheduled_jobs_due_idx
  on public.scheduled_jobs (next_run_at)
  where enabled;
create index if not exists scheduled_jobs_user_idx
  on public.scheduled_jobs (user_id, created_at desc);

alter table public.scheduled_jobs enable row level security;
revoke all on table public.scheduled_jobs from public, anon, authenticated;
grant select, insert, update, delete on table public.scheduled_jobs to authenticated;

drop policy if exists scheduled_jobs_select_own on public.scheduled_jobs;
create policy scheduled_jobs_select_own on public.scheduled_jobs for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists scheduled_jobs_insert_own on public.scheduled_jobs;
create policy scheduled_jobs_insert_own on public.scheduled_jobs for insert to authenticated
  with check (user_id = (select auth.uid()));
drop policy if exists scheduled_jobs_update_own on public.scheduled_jobs;
create policy scheduled_jobs_update_own on public.scheduled_jobs for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists scheduled_jobs_delete_own on public.scheduled_jobs;
create policy scheduled_jobs_delete_own on public.scheduled_jobs for delete to authenticated
  using (user_id = (select auth.uid()));

drop trigger if exists scheduled_jobs_set_updated_at on public.scheduled_jobs;
create trigger scheduled_jobs_set_updated_at
  before update on public.scheduled_jobs
  for each row execute function public.set_updated_at();

create table if not exists public.job_runs (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.scheduled_jobs(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'ok' check (status in ('ok', 'error')),
  summary text not null default '' check (char_length(summary) <= 2000),
  created_at timestamptz not null default now()
);
create index if not exists job_runs_user_created_idx
  on public.job_runs (user_id, created_at desc);
create index if not exists job_runs_job_created_idx
  on public.job_runs (job_id, created_at desc);

alter table public.job_runs enable row level security;
revoke all on table public.job_runs from public, anon, authenticated;
grant select, insert on table public.job_runs to authenticated;

drop policy if exists job_runs_select_own on public.job_runs;
create policy job_runs_select_own on public.job_runs for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists job_runs_insert_own on public.job_runs;
create policy job_runs_insert_own on public.job_runs for insert to authenticated
  with check (user_id = (select auth.uid()));

do $$ begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'scheduled_jobs'
  ) then
    alter publication supabase_realtime add table public.scheduled_jobs;
  end if;
end $$;

commit;
