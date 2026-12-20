-- Atlas Browser: server-only encrypted cloud session credentials.
-- Access is restricted to the service role; do not add anon/authenticated policies.
create table if not exists public.atlas_browser_session_credentials (
  owner_id text not null,
  session_id uuid not null,
  token_ciphertext text not null,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_id, session_id)
);

alter table public.atlas_browser_session_credentials enable row level security;
revoke all on table public.atlas_browser_session_credentials from anon, authenticated;
grant all on table public.atlas_browser_session_credentials to service_role;

create index if not exists atlas_browser_session_credentials_expiry_idx
  on public.atlas_browser_session_credentials (expires_at)
  where expires_at is not null;
