-- Server-only delivery log. Financial snapshots are never modified here.
create table public.roster_deliveries (
  id uuid primary key default gen_random_uuid(),
  request_key text not null unique,
  period_id text not null,
  snapshot_hash text not null,
  chat_id text not null,
  message_id bigint,
  caption text not null,
  status text not null check (status in ('sending','pending_approval','ok','needs_fix','unknown','failed')),
  actor text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.roster_deliveries enable row level security;
revoke all on public.roster_deliveries from public, anon, authenticated;
grant select,insert,update on public.roster_deliveries to service_role;
create unique index roster_single_send on public.roster_deliveries(chat_id) where status='sending';
create index roster_delivery_latest on public.roster_deliveries(chat_id,created_at desc);
