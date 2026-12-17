begin;

create table if not exists public.portal_dashboard_session_timeouts (
  workspace_company_id text not null,
  user_id text not null,
  dashboard_id text not null,
  dashboard_session_id uuid not null,
  timed_out_at timestamptz not null,
  observed_at timestamptz not null default now(),
  reason text not null check (reason in ('dashboard_expired', 'signin_expired', 'inactivity')),
  primary key (workspace_company_id, user_id, dashboard_id, dashboard_session_id)
);

alter table public.portal_dashboard_session_timeouts enable row level security;
revoke all on table public.portal_dashboard_session_timeouts from public, anon, authenticated, service_role;
grant select, insert on table public.portal_dashboard_session_timeouts to service_role;

create or replace function public.portal_team_hour_sessions_with_timeout(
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
  minutes_tracked bigint,
  timed_out_at timestamptz,
  timeout_reason text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    session.id,
    session.dashboard_name,
    session.started_at,
    session.ended_at,
    session.minutes_tracked,
    timeout.timed_out_at,
    timeout.reason as timeout_reason
  from public.portal_team_hour_sessions(
    p_workspace_company_id, p_user_id, p_before_ended_at, p_before_id
  ) session
  left join public.portal_usage_logs log
    on log.id = session.id
    and log.user_id = p_user_id
    and coalesce(log.workspace_company_id, log.company_id) = p_workspace_company_id
  left join public.portal_dashboard_session_timeouts timeout
    on timeout.workspace_company_id = p_workspace_company_id
    and timeout.user_id = p_user_id
    and timeout.dashboard_id = log.dashboard_id
    and timeout.dashboard_session_id = case
      when log.metadata->>'dashboardSessionId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then (log.metadata->>'dashboardSessionId')::uuid
    end
  order by session.ended_at desc, session.id desc;
$$;

revoke all on function public.portal_team_hour_sessions_with_timeout(text, text, timestamptz, uuid)
  from public, anon, authenticated;
grant execute on function public.portal_team_hour_sessions_with_timeout(text, text, timestamptz, uuid)
  to service_role;

commit;
