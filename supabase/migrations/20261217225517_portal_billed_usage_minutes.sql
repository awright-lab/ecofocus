begin;

create or replace function public.portal_billed_usage_minutes(
  p_company_id text,
  p_period_start date,
  p_period_end date
)
returns table (total_minutes bigint, minutes_by_user jsonb)
language sql
stable
security invoker
set search_path = ''
as $$
  with user_usage as (
    select log.user_id, sum(log.minutes_tracked) as minutes
    from public.portal_usage_logs log
    where (
        log.billing_company_id = p_company_id
        or (log.billing_company_id is null and log.company_id = p_company_id)
      )
      and log.minutes_tracked > 0
      and (p_period_start is null or log.event_at >= (p_period_start::timestamp at time zone 'UTC'))
      and (p_period_end is null or log.event_at < ((p_period_end + 1)::timestamp at time zone 'UTC'))
    group by log.user_id
  )
  select coalesce(sum(usage.minutes), 0)::bigint,
    coalesce(jsonb_object_agg(usage.user_id, usage.minutes), '{}'::jsonb)
  from user_usage usage;
$$;

revoke all on function public.portal_billed_usage_minutes(text, date, date)
  from public, anon, authenticated;
grant execute on function public.portal_billed_usage_minutes(text, date, date) to service_role;

commit;
