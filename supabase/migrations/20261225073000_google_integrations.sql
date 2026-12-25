begin;
create table if not exists public.google_oauth_states (
  state_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  redirect_uri text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create table if not exists public.google_connections (
  user_id uuid primary key references auth.users(id) on delete cascade,
  access_token text not null,
  refresh_token text,
  expires_at timestamptz not null,
  scopes text[] not null default '{}',
  email text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.google_oauth_states enable row level security;
alter table public.google_connections enable row level security;
revoke all on table public.google_oauth_states, public.google_connections from public, anon, authenticated;
create index if not exists google_oauth_states_expiry_idx on public.google_oauth_states (expires_at);
commit;
