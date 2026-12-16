begin;

create table public.portal_displayr_workspace_enrollments (
  company_id text primary key references public.portal_companies(id) on delete cascade,
  enabled_at timestamptz not null default now(),
  enabled_by_user_id text references public.portal_users(id) on delete set null
);

alter table public.portal_displayr_workspace_enrollments enable row level security;
revoke all on public.portal_displayr_workspace_enrollments from public, anon, authenticated;
grant select, insert, delete on public.portal_displayr_workspace_enrollments to service_role;

create function public.portal_displayr_enrolled_workspace_users(p_user_id text default null)
returns table (user_id text)
language sql
stable
security invoker
set search_path = ''
as $$
  select viewer.id
  from public.portal_users viewer
  join public.portal_companies workspace on workspace.id = viewer.home_company_id
  join public.portal_displayr_workspace_enrollments enrollment on enrollment.company_id = workspace.id
  join public.portal_workspace_memberships membership
    on membership.workspace_company_id = workspace.id and membership.user_id = viewer.id
  where (p_user_id is null or viewer.id = p_user_id)
    and viewer.status = 'active'
    and membership.visibility_scope = 'full'
    and (
      (workspace.subscriber_type = 'brand' and viewer.role in ('client_admin', 'client_user'))
      or (workspace.subscriber_type = 'agency' and viewer.role in ('agency_admin', 'agency_user'))
    );
$$;

revoke all on function public.portal_displayr_enrolled_workspace_users(text) from public, anon, authenticated;
grant execute on function public.portal_displayr_enrolled_workspace_users(text) to service_role;

commit;
