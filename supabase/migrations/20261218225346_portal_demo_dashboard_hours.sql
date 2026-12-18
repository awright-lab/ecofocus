begin;

create table public.portal_demo_usage_allowances (
  company_id text primary key references public.portal_companies(id) on delete cascade,
  annual_hours_limit integer not null check (annual_hours_limit >= 0),
  hours_used integer not null default 0 check (hours_used >= 0),
  period_start date,
  period_end date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.portal_demo_usage_allocations (
  company_id text not null references public.portal_demo_usage_allowances(company_id) on delete cascade,
  user_id text not null references public.portal_users(id) on delete cascade,
  allocated_hours integer not null default 0 check (allocated_hours >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, user_id)
);

create index portal_demo_usage_allocations_user_idx on public.portal_demo_usage_allocations (user_id);

create table public.portal_dashboard_usage_sessions (
  workspace_company_id text not null references public.portal_companies(id) on delete cascade,
  billing_company_id text not null references public.portal_companies(id) on delete cascade,
  user_id text not null references public.portal_users(id) on delete cascade,
  dashboard_id text not null check (btrim(dashboard_id) <> ''),
  session_id uuid not null,
  usage_pool text not null check (usage_pool in ('licensed', 'demo')),
  reported_minutes bigint not null default 0 check (reported_minutes >= 0),
  created_at timestamptz not null default now(),
  primary key (workspace_company_id, user_id, dashboard_id, session_id)
);

create index portal_dashboard_usage_sessions_user_idx on public.portal_dashboard_usage_sessions (user_id);
create index portal_dashboard_usage_sessions_billing_company_idx on public.portal_dashboard_usage_sessions (billing_company_id);

alter table public.portal_demo_usage_allowances enable row level security;
alter table public.portal_demo_usage_allocations enable row level security;
alter table public.portal_dashboard_usage_sessions enable row level security;

revoke all on public.portal_demo_usage_allowances, public.portal_demo_usage_allocations,
  public.portal_dashboard_usage_sessions from public, anon, authenticated;
grant select, insert, update, delete on public.portal_demo_usage_allowances, public.portal_demo_usage_allocations to service_role;
grant select, insert on public.portal_dashboard_usage_sessions to service_role;
grant update (reported_minutes) on public.portal_dashboard_usage_sessions to service_role;

alter table public.portal_usage_logs
  add column usage_pool text not null default 'licensed' check (usage_pool in ('licensed', 'demo'));

-- Demo Suite workspaces already had one allowance. Copy it into the Demo pool
-- and preserve its remaining balance, including the historic baseline.
-- Retain the legacy rows for the previous portal version until a plan upgrade.
insert into public.portal_demo_usage_allowances (
  company_id, annual_hours_limit, hours_used, period_start, period_end, created_at, updated_at
)
select allowance.company_id, allowance.annual_hours_limit, allowance.hours_used,
  allowance.period_start, allowance.period_end, allowance.created_at, allowance.updated_at
from public.portal_usage_allowances allowance
join public.portal_companies company on company.id = allowance.company_id
join public.portal_subscriptions subscription on subscription.id = company.subscription_id
where subscription.plan_name = 'Demo Suite';

-- A reversed window in a legacy row must not abort the migration. New writes
-- require a chronological window, and the meter rejects out-of-window usage.
alter table public.portal_demo_usage_allowances add constraint portal_demo_usage_allowance_window
  check (period_start is null or period_end is null or period_start <= period_end) not valid;

insert into public.portal_demo_usage_allocations (company_id, user_id, allocated_hours, created_at, updated_at)
select allocation.company_id, allocation.user_id, allocation.allocated_hours, allocation.created_at, allocation.updated_at
from public.portal_usage_allocations allocation
join public.portal_demo_usage_allowances allowance on allowance.company_id = allocation.company_id;

update public.portal_usage_logs log
set usage_pool = 'demo'
from public.portal_demo_usage_allowances allowance
where coalesce(log.billing_company_id, log.company_id) = allowance.company_id
  and log.minutes_tracked > 0
  and (allowance.period_start is null or log.event_at >= (allowance.period_start::timestamp at time zone 'UTC'))
  and (allowance.period_end is null or log.event_at < ((allowance.period_end + 1)::timestamp at time zone 'UTC'));

insert into public.portal_dashboard_usage_sessions (
  workspace_company_id, billing_company_id, user_id, dashboard_id, session_id, usage_pool, reported_minutes, created_at
)
select distinct on (workspace.id, log.user_id, log.dashboard_id, lower(log.metadata->>'dashboardSessionId'))
  workspace.id, billed.id, log.user_id, log.dashboard_id,
  (log.metadata->>'dashboardSessionId')::uuid, log.usage_pool,
  sum(log.minutes_tracked) over session_scope,
  log.event_at - log.minutes_tracked * interval '1 minute'
from public.portal_usage_logs log
join public.portal_companies workspace on workspace.id = coalesce(log.workspace_company_id, log.company_id)
join public.portal_companies billed on billed.id = coalesce(log.billing_company_id, log.company_id)
join public.portal_users portal_user on portal_user.id = log.user_id
where log.event_type = 'viewer_session'
  and log.source = 'portal_runtime'
  and btrim(log.dashboard_id) <> ''
  and log.metadata->>'dashboardSessionId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
window session_scope as (partition by workspace.id, log.user_id, log.dashboard_id, lower(log.metadata->>'dashboardSessionId'))
order by workspace.id, log.user_id, log.dashboard_id,
  lower(log.metadata->>'dashboardSessionId'), log.event_at, log.id;

create index portal_usage_logs_billed_pool_event_at_idx on public.portal_usage_logs (
  coalesce(billing_company_id, company_id), usage_pool, event_at
) where minutes_tracked > 0;

create function public.portal_billed_usage_minutes_by_pool(
  p_company_id text,
  p_period_start date,
  p_period_end date,
  p_usage_pool text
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
    where coalesce(log.billing_company_id, log.company_id) = p_company_id
      and log.usage_pool = p_usage_pool
      and log.minutes_tracked > 0
      and (p_period_start is null or log.event_at >= (p_period_start::timestamp at time zone 'UTC'))
      and (p_period_end is null or log.event_at < ((p_period_end + 1)::timestamp at time zone 'UTC'))
    group by log.user_id
  )
  select coalesce(sum(usage.minutes), 0)::bigint,
    coalesce(jsonb_object_agg(usage.user_id, usage.minutes), '{}'::jsonb)
  from user_usage usage;
$$;

create function public.portal_dashboard_usage_pool(
  p_workspace_company_id text,
  p_billing_company_id text,
  p_user_id text,
  p_dashboard_id text,
  p_session_id uuid,
  p_usage_pool text
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  registered_pool text;
begin
  if p_usage_pool is null or p_usage_pool not in ('licensed', 'demo')
    or p_session_id is null or coalesce(btrim(p_dashboard_id), '') = '' then
    return null;
  end if;

  insert into public.portal_dashboard_usage_sessions (
    workspace_company_id, billing_company_id, user_id, dashboard_id, session_id, usage_pool
  ) values (
    p_workspace_company_id, p_billing_company_id, p_user_id, p_dashboard_id, p_session_id, p_usage_pool
  ) on conflict do nothing;

  select session.usage_pool into registered_pool
  from public.portal_dashboard_usage_sessions session
  where session.workspace_company_id = p_workspace_company_id
    and session.user_id = p_user_id and session.dashboard_id = p_dashboard_id
    and session.session_id = p_session_id;
  return registered_pool;
end;
$$;

create function public.portal_set_demo_usage_allocation(
  p_company_id text,
  p_user_id text,
  p_allocated_hours numeric
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  hour_limit integer;
  other_allocations bigint;
  current_allocation integer;
begin
  if p_allocated_hours is null or p_allocated_hours < 0 or p_allocated_hours > 2147483647
    or p_allocated_hours <> trunc(p_allocated_hours) then
    return false;
  end if;

  -- Serialize allocations for this company, including changes to its cap.
  select annual_hours_limit into hour_limit
  from public.portal_demo_usage_allowances where company_id = p_company_id for update;
  if not found then return false; end if;

  select coalesce(sum(allocated_hours) filter (where user_id <> p_user_id), 0),
    coalesce(max(allocated_hours) filter (where user_id = p_user_id), 0)
  into other_allocations, current_allocation
  from public.portal_demo_usage_allocations where company_id = p_company_id;

  if p_allocated_hours > current_allocation and other_allocations + p_allocated_hours > hour_limit then
    return false;
  end if;

  insert into public.portal_demo_usage_allocations (company_id, user_id, allocated_hours)
  values (p_company_id, p_user_id, p_allocated_hours::integer)
  on conflict (company_id, user_id) do update
    set allocated_hours = excluded.allocated_hours, updated_at = now();
  return true;
end;
$$;

create function public.portal_check_demo_usage_allowance()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.annual_hours_limit < old.annual_hours_limit and new.annual_hours_limit < (
    select coalesce(sum(allocated_hours), 0)
    from public.portal_demo_usage_allocations where company_id = new.company_id
  ) then
    raise exception using errcode = '23514',
      message = 'Demo hours cannot be lower than the number of hours assigned to teammates.';
  end if;
  return new;
end;
$$;

create trigger portal_demo_usage_allowance_cap
before update of annual_hours_limit on public.portal_demo_usage_allowances
for each row execute function public.portal_check_demo_usage_allowance();

create function public.portal_record_demo_usage(
  p_workspace_company_id text,
  p_billing_company_id text,
  p_user_home_company_id text,
  p_user_id text,
  p_dashboard_id text,
  p_dashboard_name text,
  p_session_id uuid,
  p_minutes integer,
  p_requires_allocation boolean
)
returns table (accepted_minutes integer, usage_exhausted boolean)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  allowance public.portal_demo_usage_allowances%rowtype;
  registered public.portal_dashboard_usage_sessions%rowtype;
  today date := (now() at time zone 'UTC')::date;
  company_minutes bigint;
  teammate_minutes bigint;
  allocated_hours integer;
  checkpoint_minutes bigint;
  remaining_minutes bigint;
  accepted integer;
begin
  if p_billing_company_id is distinct from p_workspace_company_id
    or p_minutes is null or p_minutes < 1 or p_requires_allocation is null then
    return query select 0, true;
    return;
  end if;

  -- Reserve and record time under the same company lock as Demo allocations.
  select * into allowance from public.portal_demo_usage_allowances
  where company_id = p_billing_company_id for update;

  select session.* into registered from public.portal_dashboard_usage_sessions session
  where session.workspace_company_id = p_workspace_company_id
    and session.billing_company_id = p_billing_company_id and session.user_id = p_user_id
    and session.dashboard_id = p_dashboard_id and session.session_id = p_session_id
    and session.usage_pool = 'demo'
  for update;
  if not found then
    return query select 0, true;
    return;
  end if;

  -- Demo checkpoints report cumulative elapsed minutes. Clamp to the server's
  -- session age with one partial minute allowed for the final checkpoint.
  checkpoint_minutes := least(p_minutes, ceil(greatest(0, extract(epoch from clock_timestamp() - registered.created_at)) / 60)::bigint);
  if checkpoint_minutes > registered.reported_minutes then
    update public.portal_dashboard_usage_sessions
    set reported_minutes = checkpoint_minutes
    where workspace_company_id = p_workspace_company_id and user_id = p_user_id
      and dashboard_id = p_dashboard_id and session_id = p_session_id;
  end if;

  if allowance.company_id is null or today < allowance.period_start or today > allowance.period_end then
    return query select 0, true;
    return;
  end if;

  select usage.total_minutes, coalesce((usage.minutes_by_user->>p_user_id)::bigint, 0)
    into company_minutes, teammate_minutes
  from public.portal_billed_usage_minutes_by_pool(
    p_billing_company_id, allowance.period_start, allowance.period_end, 'demo'
  ) usage;

  remaining_minutes := (allowance.annual_hours_limit::bigint - allowance.hours_used) * 60 - company_minutes;
  if p_requires_allocation then
    select allocation.allocated_hours into allocated_hours
    from public.portal_demo_usage_allocations allocation
    where allocation.company_id = p_billing_company_id and allocation.user_id = p_user_id;
    remaining_minutes := least(remaining_minutes, coalesce(allocated_hours, 0)::bigint * 60 - teammate_minutes);
  end if;

  accepted := greatest(0, least(checkpoint_minutes - registered.reported_minutes, remaining_minutes))::integer;
  if accepted > 0 then
    insert into public.portal_usage_logs (
      user_id, company_id, workspace_company_id, billing_company_id, user_home_company_id,
      dashboard_id, dashboard_name, event_type, minutes_tracked, source, metadata, usage_pool
    ) values (
      p_user_id, p_billing_company_id, p_workspace_company_id, p_billing_company_id, p_user_home_company_id,
      p_dashboard_id, p_dashboard_name, 'viewer_session', accepted, 'portal_runtime',
      jsonb_build_object('dashboardSessionId', p_session_id::text), 'demo'
    );
  end if;

  return query select accepted, accepted >= remaining_minutes;
end;
$$;

revoke all on function public.portal_billed_usage_minutes_by_pool(text, date, date, text),
  public.portal_dashboard_usage_pool(text, text, text, text, uuid, text),
  public.portal_set_demo_usage_allocation(text, text, numeric), public.portal_check_demo_usage_allowance(),
  public.portal_record_demo_usage(text, text, text, text, text, text, uuid, integer, boolean)
  from public, anon, authenticated;
grant execute on function public.portal_billed_usage_minutes_by_pool(text, date, date, text),
  public.portal_dashboard_usage_pool(text, text, text, text, uuid, text),
  public.portal_set_demo_usage_allocation(text, text, numeric), public.portal_check_demo_usage_allowance(),
  public.portal_record_demo_usage(text, text, text, text, text, text, uuid, integer, boolean)
  to service_role;

commit;
