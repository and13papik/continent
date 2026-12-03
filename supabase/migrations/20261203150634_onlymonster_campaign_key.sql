create or replace function public.continental_read_onlymonster_campaign_key()
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select decrypted_secret
  from vault.decrypted_secrets
  where name = 'continental_onlymonster_campaign_token';
$$;

create or replace function public.continental_save_onlymonster_campaign_key(token_value text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  current_id uuid;
begin
  if token_value is null or length(token_value) not between 20 and 512
    or token_value !~ '^[!-~]+$' then
    raise exception 'Invalid campaign token format';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('continental_onlymonster_campaign_token', 0));
  select id into current_id from vault.secrets where name = 'continental_onlymonster_campaign_token';

  if current_id is null then
    perform vault.create_secret(token_value, 'continental_onlymonster_campaign_token', 'OnlyMonster campaign reports for Continental');
  else
    perform vault.update_secret(current_id, token_value);
  end if;
end;
$$;

revoke all on function public.continental_read_onlymonster_campaign_key() from public, anon, authenticated;
revoke all on function public.continental_save_onlymonster_campaign_key(text) from public, anon, authenticated;
grant execute on function public.continental_read_onlymonster_campaign_key() to service_role;
grant execute on function public.continental_save_onlymonster_campaign_key(text) to service_role;
