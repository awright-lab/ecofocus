begin;

create or replace function public.portal_team_hour_sessions(
  p_workspace_company_id text,
  p_user_id text,
  p_before_ended_at timestamptz default null,
  p_before_id uuid default null
)
returns table (
  id uuid,
  dashboard_name text,
  started_at timestamptz,
  ended_at timestamptz,
  minutes_tracked bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  with chunks as (
    select
      log.id,
      log.dashboard_id,
      log.dashboard_name,
      log.event_at - log.minutes_tracked * interval '1 minute' as started_at,
      log.event_at as ended_at,
      log.minutes_tracked,
      case
        when log.metadata->>'dashboardSessionId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then (log.metadata->>'dashboardSessionId')::uuid
      end as session_id
    from public.portal_usage_logs log
    where log.user_id = p_user_id
      and (
        log.workspace_company_id = p_workspace_company_id
        or (log.workspace_company_id is null and log.company_id = p_workspace_company_id)
      )
      and log.event_type = 'viewer_session'
      and log.source = 'portal_runtime'
      and log.minutes_tracked > 0
  ), legacy_chunks as (
    select chunks.*,
      max(chunks.ended_at) over (
        partition by chunks.dashboard_id
        order by chunks.started_at, chunks.ended_at, chunks.id
        rows between unbounded preceding and 1 preceding
      ) as previous_end
    from chunks
    where chunks.session_id is null
  ), session_chunks as (
    select chunks.*, null::bigint as legacy_session
    from chunks
    where chunks.session_id is not null

    union all

    select
      legacy.id,
      legacy.dashboard_id,
      legacy.dashboard_name,
      legacy.started_at,
      legacy.ended_at,
      legacy.minutes_tracked,
      legacy.session_id,
      sum(case when legacy.previous_end is null
        or legacy.started_at > legacy.previous_end + interval '2 minutes' then 1 else 0 end) over (
        partition by legacy.dashboard_id
        order by legacy.started_at, legacy.ended_at, legacy.id
        rows unbounded preceding
      ) as legacy_session
    from legacy_chunks legacy
  ), sessions as (
    select
      (array_agg(chunk.id order by chunk.ended_at, chunk.id))[1] as id,
      (array_agg(chunk.dashboard_name order by chunk.ended_at, chunk.id))[1] as dashboard_name,
      min(chunk.started_at) as started_at,
      max(chunk.ended_at) as ended_at,
      sum(chunk.minutes_tracked) as minutes_tracked
    from session_chunks chunk
    group by chunk.dashboard_id, chunk.session_id, chunk.legacy_session
  )
  select session.id, session.dashboard_name, session.started_at, session.ended_at, session.minutes_tracked
  from sessions session
  where (p_before_ended_at is null and p_before_id is null)
    or (p_before_ended_at is not null and p_before_id is not null
      and (session.ended_at, session.id) < (p_before_ended_at, p_before_id))
  order by session.ended_at desc, session.id desc
  limit 26;
$$;

revoke all on function public.portal_team_hour_sessions(text, text, timestamptz, uuid)
  from public, anon, authenticated;
grant execute on function public.portal_team_hour_sessions(text, text, timestamptz, uuid)
  to service_role;

commit;
