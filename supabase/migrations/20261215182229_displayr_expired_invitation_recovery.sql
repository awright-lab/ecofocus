begin;

alter table public.portal_displayr_provisioning
  add column if not exists recovery_requested_at timestamptz,
  add column if not exists recovery_invite_attempted_at timestamptz;

create or replace function public.portal_displayr_resume_invitation(p_user_id text)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.portal_displayr_provisioning
  set stage = 'invitation_pending',
      reason = 'invitation_retry_requested',
      recovery_requested_at = now(),
      next_attempt_at = now(),
      updated_at = now()
  where user_id = p_user_id
    and stage = 'needs_attention'
    and reason = 'provisioning_timeout'
    and created_at < now() - interval '1 day'
    and invite_attempted_at is not null
    and activation_attempted_at is null
    and displayr_user_id is null
    and recovery_requested_at is null
    and recovery_invite_attempted_at is null
    and lease_id is null
    and lease_until is null;

  return found;
end;
$$;

create or replace function public.portal_displayr_provisioning_permit_invite_retry(
  p_user_id text,
  p_lease_id uuid
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.portal_displayr_provisioning
  set reason = 'invitation_retry_attempted',
      recovery_invite_attempted_at = case when recovery_requested_at is not null then now() end,
      updated_at = now()
  where user_id = p_user_id
    and lease_id = p_lease_id
    and lease_until > now()
    and stage = 'invitation_pending'
    and reason = 'invitation_retry_requested'
    and invite_attempted_at is not null
    and activation_attempted_at is null
    and displayr_user_id is null
    and recovery_invite_attempted_at is null
    and coalesce(recovery_requested_at, created_at) > now() - interval '1 day';

  return found;
end;
$$;

create or replace function public.portal_displayr_release_provisioning(
  p_user_id text,
  p_lease_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.portal_displayr_provisioning
  set lease_id = null,
      lease_until = null,
      next_attempt_at = now() + interval '1 minute',
      updated_at = now(),
      stage = case
        when stage not in ('ready', 'needs_attention')
          and coalesce(recovery_requested_at, created_at) < now() - interval '1 day'
          then 'needs_attention'
        else stage
      end,
      reason = case
        when stage not in ('ready', 'needs_attention')
          and coalesce(recovery_requested_at, created_at) < now() - interval '1 day'
          then 'provisioning_timeout'
        else reason
      end
  where user_id = p_user_id
    and lease_id = p_lease_id
    and lease_until > now();

  return found;
end;
$$;

revoke all on function public.portal_displayr_resume_invitation(text),
  public.portal_displayr_provisioning_permit_invite_retry(text, uuid)
  from public, anon, authenticated;

grant execute on function public.portal_displayr_resume_invitation(text),
  public.portal_displayr_provisioning_permit_invite_retry(text, uuid)
  to service_role;

commit;
