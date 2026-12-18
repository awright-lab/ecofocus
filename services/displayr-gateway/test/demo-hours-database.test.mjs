import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

const readMigration = (name) => readFile(new URL(`../../../supabase/migrations/${name}`, import.meta.url), "utf8");
const historicSession = "00000000-0000-4000-8000-000000000001";
const demoSession = "00000000-0000-4000-8000-000000000002";
const adminSession = "00000000-0000-4000-8000-000000000003";
const unregisteredSession = "00000000-0000-4000-8000-000000000004";
const blockedSession = "00000000-0000-4000-8000-000000000005";
const boundedSession = "00000000-0000-4000-8000-000000000006";

test("Demo hours preserve legacy trial balances and isolate capped usage from licensed hours", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create table public.portal_subscriptions (
        id text primary key, plan_name text not null, seats_used integer not null default 0,
        seats_purchased integer not null default 1, renewal_date date,
        billing_status text not null default 'not_invoiced', latest_invoice_id text,
        latest_invoice_status text, latest_invoice_amount_due integer, latest_invoice_amount_paid integer,
        latest_invoice_currency text, latest_invoice_due_at timestamptz, latest_invoice_paid_at timestamptz
      );
      create table public.portal_companies (
        id text primary key, subscription_id text not null references public.portal_subscriptions(id),
        subscriber_type text not null default 'brand'
      );
      create table public.portal_users (id text primary key);
      create table public.portal_usage_allowances (
        company_id text primary key references public.portal_companies(id),
        annual_hours_limit integer not null check (annual_hours_limit < 200),
        hours_used integer not null default 0, period_start date, period_end date,
        created_at timestamptz not null default now(), updated_at timestamptz not null default now()
      );
      create table public.portal_usage_allocations (
        company_id text not null references public.portal_companies(id), user_id text not null references public.portal_users(id),
        allocated_hours integer not null, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
        primary key (company_id, user_id)
      );
      create table public.portal_usage_logs (
        id uuid primary key default gen_random_uuid(), user_id text not null, company_id text not null,
        workspace_company_id text, billing_company_id text, user_home_company_id text,
        dashboard_id text not null, dashboard_name text not null, event_type text not null,
        event_at timestamptz not null default now(), minutes_tracked integer not null,
        source text not null default 'portal_runtime', metadata jsonb not null default '{}'::jsonb
      );
      grant select, insert on public.portal_usage_logs to service_role;
      grant select, update on public.portal_subscriptions to service_role;
      grant select on public.portal_companies to service_role;
      grant select, insert, update on public.portal_usage_allowances to service_role;
      grant select, delete on public.portal_usage_allocations to service_role;

      insert into public.portal_subscriptions values ('trial-plan', 'Demo Suite'), ('paid-plan', 'Enterprise Insight Suite');
      insert into public.portal_companies values ('trial', 'trial-plan'), ('paid', 'paid-plan');
      insert into public.portal_users values ('member'), ('other'), ('admin');
      insert into public.portal_usage_allowances (company_id, annual_hours_limit, hours_used, period_start, period_end)
        values ('trial', 5, 1, '2025-01-01', '2025-12-31'), ('paid', 40, 0, null, null);
      insert into public.portal_usage_allocations (company_id, user_id, allocated_hours) values ('trial', 'member', 2), ('paid', 'member', 10);
      insert into public.portal_usage_logs (user_id, company_id, dashboard_id, dashboard_name, event_type, event_at, minutes_tracked, metadata)
        values ('member', 'trial', 'demo-report', 'Demo', 'viewer_session', '2025-12-31 23:59:00+00', 30, '{"dashboardSessionId":"${historicSession}"}'),
        ('member', 'trial', 'historic', 'Prior period', 'viewer_session', '2024-12-31 23:59:00+00', 90, '{}'),
        ('member', 'paid', 'paid-report', 'Licensed', 'viewer_session', '2025-01-01 00:00:00+00', 75, '{"dashboardSessionId":"invalid-uuid"}');
    `);

    await db.exec(await readMigration("20261217225517_portal_billed_usage_minutes.sql"));
    await db.exec(await readMigration("20261218223417_portal_demo_dashboard_hours.sql"));
    await db.exec(await readMigration("20261218223442_portal_demo_workspace_upgrade.sql"));

    const first = async (sql, parameters) => (await db.query(sql, parameters)).rows[0];
    const balance = (company, pool, start = null, end = null) => first(
      "select * from public.portal_billed_usage_minutes_by_pool($1, $2, $3, $4)",
      [company, start, end, pool],
    );
    const register = (workspace, billed, user, dashboard, id, pool) => first(
      "select public.portal_dashboard_usage_pool($1, $2, $3, $4, $5, $6) as usage_pool",
      [workspace, billed, user, dashboard, id, pool],
    );
    const allocate = async (company, user, hours) => (await first(
      "select public.portal_set_demo_usage_allocation($1, $2, $3) as accepted", [company, user, hours],
    )).accepted;
    const record = (user, session, minutes, requiresAllocation, billed = "paid") => first(
      "select * from public.portal_record_demo_usage('paid', $1, 'paid', $2, 'demo-report', 'Demo', $3, $4, $5)",
      [billed, user, session, minutes, requiresAllocation],
    );
    const ageSession = async (session, seconds) => {
      await db.exec("reset role");
      await db.query(
        "update public.portal_dashboard_usage_sessions set created_at = clock_timestamp() - $2::int * interval '1 second' where session_id = $1",
        [session, seconds],
      );
      await db.exec("set role service_role");
    };
    const upgrade = (company, subscription, hours) => first(
      "select * from public.portal_upgrade_demo_usage($1, $2, 2, $3, '2026-12-31')",
      [company, subscription, hours],
    );

    assert.deepEqual((await db.query("select company_id, annual_hours_limit, hours_used from public.portal_demo_usage_allowances")).rows,
      [{ company_id: "trial", annual_hours_limit: 5, hours_used: 1 }]);
    assert.deepEqual((await db.query("select company_id, user_id, allocated_hours from public.portal_demo_usage_allocations")).rows,
      [{ company_id: "trial", user_id: "member", allocated_hours: 2 }]);
    assert.equal((await balance("trial", "demo", "2025-01-01", "2025-12-31")).total_minutes, 30);
    assert.equal((await balance("trial", "licensed")).total_minutes, 90);
    assert.equal((await balance("paid", "licensed")).total_minutes, 75);
    assert.equal((await first("select total_minutes from public.portal_billed_usage_minutes('trial', '2025-01-01', '2025-12-31')")).total_minutes, 30);
    assert.equal((await register("trial", "trial", "member", "demo-report", historicSession, "licensed")).usage_pool, "demo");
    assert.equal((await first("select reported_minutes from public.portal_dashboard_usage_sessions where session_id = $1", [historicSession])).reported_minutes, 30);
    assert.equal(await allocate("paid", "member", 1), false);

    await db.exec("set role service_role; insert into public.portal_demo_usage_allowances (company_id, annual_hours_limit) values ('paid', 2)");
    assert.equal((await register("paid", "paid", "member", "demo-report", demoSession, "demo")).usage_pool, "demo");
    assert.equal((await register("paid", "trial", "member", "demo-report", demoSession, "licensed")).usage_pool, "demo");
    assert.equal((await first("select billing_company_id from public.portal_dashboard_usage_sessions where session_id = $1", [demoSession])).billing_company_id, "paid");
    assert.deepEqual(await record("member", unregisteredSession, 30, true), { accepted_minutes: 0, usage_exhausted: true });
    assert.deepEqual(await record("member", demoSession, 30, true, "trial"), { accepted_minutes: 0, usage_exhausted: true });
    await register("paid", "paid", "member", "demo-report", blockedSession, "demo");
    assert.deepEqual(await record("member", blockedSession, 1, true), { accepted_minutes: 0, usage_exhausted: true });
    assert.equal(await allocate("paid", "member", 1.5), false);
    assert.equal(await allocate("paid", "member", 1), true);
    assert.equal(await allocate("paid", "other", 2), false);
    assert.equal(await allocate("paid", "other", 1), true);
    await assert.rejects(db.exec("update public.portal_demo_usage_allowances set annual_hours_limit = 1 where company_id='paid'"),
      { code: "23514" });
    await ageSession(demoSession, 7200);
    assert.deepEqual(await record("member", demoSession, 40, true), { accepted_minutes: 40, usage_exhausted: false });
    assert.deepEqual(await record("member", demoSession, 40, true), { accepted_minutes: 0, usage_exhausted: false });
    assert.deepEqual(await record("member", demoSession, 30, true), { accepted_minutes: 0, usage_exhausted: false });
    assert.deepEqual(await record("member", demoSession, 70, true), { accepted_minutes: 20, usage_exhausted: true });
    assert.deepEqual(await record("member", demoSession, 70, true), { accepted_minutes: 0, usage_exhausted: true });
    await register("paid", "paid", "other", "demo-report", boundedSession, "demo");
    await ageSession(boundedSession, 62);
    assert.deepEqual(await record("other", boundedSession, 100, true), { accepted_minutes: 2, usage_exhausted: false });
    assert.equal((await register("paid", "paid", "admin", "demo-report", adminSession, "demo")).usage_pool, "demo");
    await ageSession(adminSession, 7200);
    assert.deepEqual(await record("admin", adminSession, 90, false), { accepted_minutes: 58, usage_exhausted: true });
    assert.deepEqual(await balance("paid", "demo"), { total_minutes: 120, minutes_by_user: { member: 60, other: 2, admin: 58 } });
    assert.deepEqual(await balance("paid", "licensed"), { total_minutes: 75, minutes_by_user: { member: 75 } });
    await db.exec("reset role");

    for (const role of ["anon", "authenticated"]) {
      await db.exec(`set role ${role}`);
      await assert.rejects(balance("trial", "demo"), /permission denied/);
      await assert.rejects(allocate("paid", "member", 0), /permission denied/);
      await assert.rejects(register("paid", "paid", "member", "demo-report", demoSession, "demo"), /permission denied/);
      await assert.rejects(record("member", demoSession, 1, true), /permission denied/);
      await assert.rejects(upgrade("trial", "trial-plan", 120), /permission denied/);
      await assert.rejects(db.query("select * from public.portal_demo_usage_allowances"), /permission denied/);
      await assert.rejects(db.query("select * from public.portal_demo_usage_allocations"), /permission denied/);
      await assert.rejects(db.query("select * from public.portal_dashboard_usage_sessions"), /permission denied/);
      await db.exec("reset role");
    }

    await db.exec(`
      update public.portal_subscriptions
      set seats_used = 3, billing_status = 'invoice_sent', latest_invoice_id = 'demo-invoice'
      where id = 'trial-plan';
      set role service_role;
    `);
    await assert.rejects(upgrade("trial", "trial-plan", 200), { code: "23514" });
    assert.equal((await first("select plan_name from public.portal_subscriptions where id = 'trial-plan'")).plan_name, "Demo Suite");
    assert.equal((await first("select allocated_hours from public.portal_usage_allocations where company_id = 'trial'")).allocated_hours, 2);
    assert.equal(await upgrade("trial", "paid-plan", 120), undefined);
    assert.deepEqual(await upgrade("trial", "trial-plan", 120), { seats_purchased: 3, billing_status: "not_invoiced" });
    assert.equal((await first("select latest_invoice_id from public.portal_subscriptions where id = 'trial-plan'")).latest_invoice_id, null);
    assert.deepEqual(await first("select annual_hours_limit, hours_used, period_end::text from public.portal_usage_allowances where company_id = 'trial'"),
      { annual_hours_limit: 120, hours_used: 0, period_end: "2026-12-31" });
    assert.equal(await first("select allocated_hours from public.portal_usage_allocations where company_id = 'trial'"), undefined);
    assert.equal((await first("select allocated_hours from public.portal_demo_usage_allocations where company_id = 'trial'")).allocated_hours, 2);
    assert.equal((await first("select hours_used from public.portal_demo_usage_allowances where company_id = 'trial'")).hours_used, 1);
    assert.equal((await balance("trial", "demo", "2025-01-01", "2025-12-31")).total_minutes, 30);
    assert.equal(await upgrade("trial", "trial-plan", 160), undefined);
    assert.equal((await first("select annual_hours_limit from public.portal_usage_allowances where company_id = 'trial'")).annual_hours_limit, 120);
  } finally {
    await db.close();
  }
});
