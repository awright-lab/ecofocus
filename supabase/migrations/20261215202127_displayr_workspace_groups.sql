begin;

create table if not exists public.portal_displayr_workspace_groups (
  workspace_id text primary key references public.portal_companies(id) on delete cascade,
  displayr_company_id text check (displayr_company_id ~ '^[1-9][0-9]{0,15}$'),
  owner_marker uuid not null unique default gen_random_uuid(),
  reserved_name text check (reserved_name = btrim(reserved_name) and length(reserved_name) between 1 and 200),
  displayr_group_id text check (displayr_group_id ~ '^[1-9][0-9]{0,15}$'),
  stage text not null default 'pending' check (stage in ('pending', 'ready', 'needs_attention')),
  reason text,
  create_attempted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  next_attempt_at timestamptz not null default now(),
  lease_id uuid,
  lease_until timestamptz,
  check ((reserved_name is null) = (create_attempted_at is null)),
  check (reserved_name is null or displayr_company_id is not null),
  check ((stage = 'ready') = (displayr_group_id is not null)),
  check ((lease_id is null) = (lease_until is null))
);

create unique index if not exists portal_displayr_workspace_groups_reserved_name_idx
  on public.portal_displayr_workspace_groups (displayr_company_id, lower(reserved_name))
  where reserved_name is not null;
create unique index if not exists portal_displayr_workspace_groups_provider_id_idx
  on public.portal_displayr_workspace_groups (displayr_company_id, displayr_group_id)
  where displayr_group_id is not null;
create index if not exists portal_displayr_workspace_groups_due_idx
  on public.portal_displayr_workspace_groups (next_attempt_at, workspace_id)
  where stage = 'pending';

alter table public.portal_displayr_workspace_groups enable row level security;
revoke all on public.portal_displayr_workspace_groups from public, anon, authenticated;
grant select, insert, update on public.portal_displayr_workspace_groups to service_role;

create or replace function public.portal_displayr_enqueue_workspace_group()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  insert into public.portal_displayr_workspace_groups (workspace_id)
  values (new.id)
  on conflict (workspace_id) do nothing;
  return new;
end;
$$;

create or replace trigger portal_displayr_enqueue_workspace_group
after insert on public.portal_companies
for each row
when (new.subscriber_type in ('brand', 'agency'))
execute function public.portal_displayr_enqueue_workspace_group();

create or replace function public.portal_displayr_claim_workspace_group(p_displayr_company_id text)
returns table (
  workspace_id text,
  workspace_name text,
  owner_marker uuid,
  reserved_name text,
  create_attempted_at timestamptz,
  lease_id uuid
)
language sql
security invoker
set search_path = ''
as $$
  with candidate as (
    select job.workspace_id, company.name as workspace_name
    from public.portal_displayr_workspace_groups job
    join public.portal_companies company on company.id = job.workspace_id
    where p_displayr_company_id ~ '^[1-9][0-9]{0,15}$'
      and job.stage = 'pending'
      and job.next_attempt_at <= now()
      and (job.lease_until is null or job.lease_until <= now())
      and (job.displayr_company_id is null or job.displayr_company_id = p_displayr_company_id)
      and company.subscriber_type in ('brand', 'agency')
      and exists (
        select 1
        from public.portal_users admin
        join public.portal_workspace_memberships membership
          on membership.user_id = admin.id and membership.workspace_company_id = company.id
        where admin.home_company_id = company.id
          and admin.status in ('active', 'invited')
          and membership.membership_role = 'workspace_admin'
          and membership.visibility_scope = 'full'
          and admin.role = case company.subscriber_type
            when 'brand' then 'client_admin'
            when 'agency' then 'agency_admin'
          end
      )
    order by job.next_attempt_at, job.workspace_id
    limit 1
    for update of job skip locked
  )
  update public.portal_displayr_workspace_groups job
  set displayr_company_id = p_displayr_company_id,
      lease_id = gen_random_uuid(),
      lease_until = now() + interval '5 minutes',
      updated_at = now()
  from candidate
  where job.workspace_id = candidate.workspace_id
  returning job.workspace_id, candidate.workspace_name, job.owner_marker,
    job.reserved_name, job.create_attempted_at, job.lease_id;
$$;

create or replace function public.portal_displayr_permit_workspace_group(
  p_workspace_id text,
  p_lease_id uuid,
  p_displayr_company_id text,
  p_group_name text
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.portal_displayr_workspace_groups job
  set reserved_name = p_group_name,
      create_attempted_at = now(),
      updated_at = now()
  where job.workspace_id = p_workspace_id
    and job.lease_id = p_lease_id
    and job.lease_until > now()
    and job.displayr_company_id = p_displayr_company_id
    and job.stage = 'pending'
    and job.create_attempted_at is null
    and length(p_group_name) between 1 and 200
    and p_group_name = btrim(p_group_name)
    and exists (
      select 1
      from public.portal_companies company
      join public.portal_users admin on admin.home_company_id = company.id
      join public.portal_workspace_memberships membership
        on membership.user_id = admin.id and membership.workspace_company_id = company.id
      where company.id = job.workspace_id
        and company.subscriber_type in ('brand', 'agency')
        and admin.status in ('active', 'invited')
        and membership.membership_role = 'workspace_admin'
        and membership.visibility_scope = 'full'
        and admin.role = case company.subscriber_type
          when 'brand' then 'client_admin'
          when 'agency' then 'agency_admin'
        end
    );

  return found;
exception when unique_violation then
  return false;
end;
$$;

create or replace function public.portal_displayr_finish_workspace_group(
  p_workspace_id text,
  p_lease_id uuid,
  p_displayr_company_id text,
  p_group_id text,
  p_reason text
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.portal_displayr_workspace_groups
  set displayr_group_id = p_group_id,
      stage = case when p_group_id is not null then 'ready' else 'needs_attention' end,
      reason = p_reason,
      lease_id = null,
      lease_until = null,
      updated_at = now()
  where workspace_id = p_workspace_id
    and lease_id = p_lease_id
    and lease_until > now()
    and displayr_company_id = p_displayr_company_id
    and stage = 'pending'
    and (
      (
        p_group_id ~ '^[1-9][0-9]{0,15}$'
        and p_reason is null
        and create_attempted_at is not null
      ) or (
        p_group_id is null
        and p_reason in ('group_ownership_unconfirmed', 'group_form_unavailable')
      )
    );

  return found;
exception when unique_violation then
  return false;
end;
$$;

create or replace function public.portal_displayr_release_workspace_group(
  p_workspace_id text,
  p_lease_id uuid,
  p_displayr_company_id text
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.portal_displayr_workspace_groups
  set lease_id = null,
      lease_until = null,
      next_attempt_at = now() + interval '1 minute',
      updated_at = now(),
      stage = case
        when create_attempted_at < now() - interval '24 hours' then 'needs_attention'
        else stage
      end,
      reason = case
        when create_attempted_at < now() - interval '24 hours' then 'group_creation_timeout'
        else reason
      end
  where workspace_id = p_workspace_id
    and lease_id = p_lease_id
    and lease_until > now()
    and displayr_company_id = p_displayr_company_id
    and stage = 'pending';

  return found;
end;
$$;

revoke all on function public.portal_displayr_enqueue_workspace_group(),
  public.portal_displayr_claim_workspace_group(text),
  public.portal_displayr_permit_workspace_group(text, uuid, text, text),
  public.portal_displayr_finish_workspace_group(text, uuid, text, text, text),
  public.portal_displayr_release_workspace_group(text, uuid, text)
  from public, anon, authenticated;

grant execute on function public.portal_displayr_enqueue_workspace_group(),
  public.portal_displayr_claim_workspace_group(text),
  public.portal_displayr_permit_workspace_group(text, uuid, text, text),
  public.portal_displayr_finish_workspace_group(text, uuid, text, text, text),
  public.portal_displayr_release_workspace_group(text, uuid, text)
  to service_role;

commit;
