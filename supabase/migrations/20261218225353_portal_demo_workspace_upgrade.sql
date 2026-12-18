begin;

create or replace function public.portal_upgrade_demo_usage(
  p_company_id text,
  p_subscription_id text,
  p_seats_purchased integer,
  p_annual_hours_limit integer,
  p_default_renewal_date date
)
returns table (seats_purchased integer, billing_status text)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  upgraded_seats integer;
  upgraded_billing_status text;
  upgraded_renewal_date date;
  renewal_year integer;
begin
  if p_seats_purchased is null or p_seats_purchased < 1
     or p_annual_hours_limit is null or p_annual_hours_limit < 1
     or p_default_renewal_date is null then
    raise exception 'A licensed allowance, seat count, and renewal date are required.';
  end if;

  -- The conditional plan update serializes retries before they can reset licensed balances.
  update public.portal_subscriptions as subscription
  set
    plan_name = 'Enterprise Insight Suite',
    seats_purchased = greatest(p_seats_purchased, subscription.seats_used),
    renewal_date = coalesce(subscription.renewal_date, p_default_renewal_date),
    billing_status = case when subscription.billing_status = 'paid' then 'paid' else 'not_invoiced' end,
    latest_invoice_id = case when subscription.billing_status = 'paid' then subscription.latest_invoice_id end,
    latest_invoice_status = case when subscription.billing_status = 'paid' then subscription.latest_invoice_status end,
    latest_invoice_amount_due = case when subscription.billing_status = 'paid' then subscription.latest_invoice_amount_due end,
    latest_invoice_amount_paid = case when subscription.billing_status = 'paid' then subscription.latest_invoice_amount_paid end,
    latest_invoice_currency = case when subscription.billing_status = 'paid' then subscription.latest_invoice_currency end,
    latest_invoice_due_at = case when subscription.billing_status = 'paid' then subscription.latest_invoice_due_at end,
    latest_invoice_paid_at = case when subscription.billing_status = 'paid' then subscription.latest_invoice_paid_at end
  from public.portal_companies as company
  where company.id = p_company_id
    and company.subscriber_type in ('brand', 'agency')
    and company.subscription_id = p_subscription_id
    and subscription.id = company.subscription_id
    and subscription.plan_name = 'Demo Suite'
  returning subscription.seats_purchased, subscription.billing_status, subscription.renewal_date
  into upgraded_seats, upgraded_billing_status, upgraded_renewal_date;

  if not found then
    return;
  end if;

  renewal_year := extract(year from upgraded_renewal_date)::integer;

  -- The migration retained these demo allocations for older deployments.
  delete from public.portal_usage_allocations as allocation where allocation.company_id = p_company_id;

  insert into public.portal_usage_allowances (
    company_id, annual_hours_limit, hours_used, period_start, period_end
  ) values (
    p_company_id, p_annual_hours_limit, 0,
    make_date(renewal_year, 1, 1), make_date(renewal_year, 12, 31)
  )
  on conflict (company_id) do update set
    annual_hours_limit = excluded.annual_hours_limit,
    hours_used = excluded.hours_used,
    period_start = excluded.period_start,
    period_end = excluded.period_end;

  return query select upgraded_seats, upgraded_billing_status;
end;
$$;

revoke all on function public.portal_upgrade_demo_usage(text, text, integer, integer, date)
  from public, anon, authenticated;
grant execute on function public.portal_upgrade_demo_usage(text, text, integer, integer, date)
  to service_role;

commit;
