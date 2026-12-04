create table public.om_model_checks (
  id uuid primary key default gen_random_uuid(),
  account_id text not null check (account_id ~ '^[0-9]{1,19}$'),
  title text not null check (char_length(btrim(title)) between 1 and 160),
  plan text not null check (char_length(btrim(plan)) between 1 and 1500),
  status text not null default 'planned' check (status in ('planned','active','completed','stopped')),
  revision integer not null default 1 check (revision >= 1),
  outcome text check (outcome in ('promising','no_improvement','inconclusive')),
  result text check (char_length(result) <= 2000),
  source_id uuid references public.om_model_checks (id),
  campaigns jsonb check (campaigns is null or jsonb_typeof(campaigns) = 'object'),
  next_capture_at timestamptz,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index om_model_checks_account_created on public.om_model_checks (account_id, created_at desc);
create index om_model_checks_source on public.om_model_checks (source_id) where source_id is not null;
create index om_model_checks_next_capture on public.om_model_checks (next_capture_at, id)
  where status = 'active' and next_capture_at is not null;

create table public.om_model_check_snapshots (
  check_id uuid not null references public.om_model_checks (id),
  slot text not null check (slot in ('control','test')),
  hours smallint not null check (hours in (24,72)),
  sampled_at timestamptz not null,
  sent integer not null check (sent > 0),
  opened integer check (opened between 0 and sent),
  purchased integer not null check (purchased between 0 and sent),
  gross numeric(14,2) not null check (gross >= 0),
  primary key (check_id, slot, hours)
);

alter table public.om_model_checks enable row level security;
alter table public.om_model_check_snapshots enable row level security;
revoke all on table public.om_model_checks, public.om_model_check_snapshots from public, anon, authenticated;
grant select,insert,update on table public.om_model_checks to service_role;
grant select,insert on table public.om_model_check_snapshots to service_role;
