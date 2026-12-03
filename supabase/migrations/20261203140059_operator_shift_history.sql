create table public.om_operator_shift_snapshots (
  source_id text not null,
  shift_date date not null,
  shift_index smallint not null check (shift_index between 1 and 4),
  captured_at timestamptz not null,
  payload jsonb not null,
  primary key (source_id, shift_index, shift_date, captured_at)
);

alter table public.om_operator_shift_snapshots enable row level security;
revoke all on public.om_operator_shift_snapshots from public, anon, authenticated;
grant select, insert on public.om_operator_shift_snapshots to service_role;

create view public.om_latest_operator_shift_snapshots with (security_invoker = true) as
  select distinct on (source_id, shift_index, shift_date)
    source_id, shift_index, shift_date, captured_at, payload
  from public.om_operator_shift_snapshots
  order by source_id, shift_index, shift_date, captured_at desc;

revoke all on public.om_latest_operator_shift_snapshots from public, anon, authenticated;
grant select on public.om_latest_operator_shift_snapshots to service_role;
