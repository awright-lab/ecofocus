import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("workspace groups queue once, preserve ownership, and fence Displayr writes", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create table public.portal_companies (
        id text primary key, name text not null, subscriber_type text not null
      );
      create table public.portal_users (
        id text primary key, home_company_id text not null, role text not null,
        status text not null
      );
      create table public.portal_workspace_memberships (
        workspace_company_id text not null, user_id text not null,
        membership_role text not null, visibility_scope text not null
      );
      grant all on public.portal_companies, public.portal_users,
        public.portal_workspace_memberships to service_role;
      insert into public.portal_companies values ('old', 'Previous company', 'brand');
    `);
    const migration = await readFile(
      new URL(
        "../../../supabase/migrations/20261215202127_displayr_workspace_groups.sql",
        import.meta.url,
      ),
      "utf8",
    );
    await db.exec(migration);

    const first = async (sql, values = []) => (await db.query(sql, values)).rows[0];
    const rpc = async (sql, values) => (await first(sql, values)).accepted;
    for (const role of ["anon", "authenticated"]) {
      assert.deepEqual(
        await first(`
          select
            has_table_privilege($1, 'public.portal_displayr_workspace_groups', 'SELECT') as read,
            has_function_privilege($1, 'public.portal_displayr_claim_workspace_group(text)', 'EXECUTE') as claim,
            has_function_privilege($1, 'public.portal_displayr_permit_workspace_group(text,uuid,text,text)', 'EXECUTE') as permit,
            has_function_privilege($1, 'public.portal_displayr_finish_workspace_group(text,uuid,text,text,text)', 'EXECUTE') as finish,
            has_function_privilege($1, 'public.portal_displayr_release_workspace_group(text,uuid,text)', 'EXECUTE') as release
        `, [role]),
        { read: false, claim: false, permit: false, finish: false, release: false },
      );
    }
    await db.exec("set role service_role");
    const workspace = (id) => first(
      "select * from public.portal_displayr_workspace_groups where workspace_id = $1",
      [id],
    );
    const claim = (company = "100") => first(
      "select * from public.portal_displayr_claim_workspace_group($1)", [company],
    );
    const permit = (job, name, company = "100") => rpc(
      "select public.portal_displayr_permit_workspace_group($1,$2,$3,$4) as accepted",
      [job.workspace_id, job.lease_id, company, name],
    );
    const finish = (job, groupId, reason = null) => rpc(
      "select public.portal_displayr_finish_workspace_group($1,$2,'100',$3,$4) as accepted",
      [job.workspace_id, job.lease_id, groupId, reason],
    );
    const release = (job) => rpc(
      "select public.portal_displayr_release_workspace_group($1,$2,'100') as accepted",
      [job.workspace_id, job.lease_id],
    );
    const addPrimaryAdmin = (id, role, status, scope = "full") => db.query(`
      with added as (
        insert into public.portal_users (id, home_company_id, role, status)
        values ($1 || '-admin', $1, $2, $3) returning id
      )
      insert into public.portal_workspace_memberships
      select $1, id, 'workspace_admin', $4 from added
    `, [id, role, status, scope]);

    await db.exec(`
      insert into public.portal_companies values
        ('old', 'Previous company', 'brand'),
        ('internal', 'EcoFocus', 'internal'),
        ('brand', 'Example', 'brand')
      on conflict (id) do update set name = excluded.name
    `);
    assert.equal(await workspace("old"), undefined);
    assert.equal(await workspace("internal"), undefined);
    const queued = await workspace("brand");
    assert.ok(queued.owner_marker);
    assert.equal(await claim(), undefined);

    await addPrimaryAdmin("brand", "client_admin", "inactive", "limited");
    assert.equal(await claim(), undefined);
    await db.exec("update public.portal_users set status = 'invited' where id = 'brand-admin'");
    assert.equal(await claim(), undefined);
    await db.exec("update public.portal_workspace_memberships set visibility_scope = 'full' where user_id = 'brand-admin'");
    const brand = await claim();
    assert.equal(brand.workspace_name, "Example");
    assert.equal(brand.owner_marker, queued.owner_marker);
    assert.equal(await claim(), undefined);
    assert.equal(await finish(brand, "400"), false);
    assert.equal(await permit(brand, "Example", "101"), false);
    assert.deepEqual((await Promise.all([
      permit(brand, "Example"),
      permit(brand, "Example"),
    ])).sort(), [false, true]);
    assert.equal(await finish(brand, "400"), true);
    assert.equal(await finish(brand, "401"), false);

    await db.exec(`
      insert into public.portal_companies values
        ('brand', 'Example renamed', 'brand'),
        ('agency', 'example', 'agency')
      on conflict (id) do update set name = excluded.name
    `);
    assert.equal((await workspace("brand")).owner_marker, queued.owner_marker);
    assert.equal((await workspace("brand")).displayr_group_id, "400");
    await addPrimaryAdmin("agency", "agency_admin", "active");
    const agency = await claim();
    assert.equal(agency.workspace_id, "agency");
    assert.equal(await permit(agency, "example"), false);
    assert.equal((await workspace("agency")).create_attempted_at, null);
    assert.equal(await permit(agency, "example v2"), true);
    assert.equal(await finish(agency, "400"), false);
    assert.equal(await finish(agency, "401"), true);
    assert.equal(await claim(), undefined);

    await db.exec("insert into public.portal_companies values ('timeout', 'Timeout', 'brand')");
    await addPrimaryAdmin("timeout", "client_admin", "active");
    await db.exec("update public.portal_displayr_workspace_groups set created_at = now() - interval '3 days' where workspace_id = 'timeout'");
    const timeout = await claim();
    assert.equal(await permit(timeout, "Timeout"), true);
    assert.equal(await release(timeout), true);
    assert.equal((await workspace("timeout")).stage, "pending");
    await db.exec("update public.portal_displayr_workspace_groups set next_attempt_at = now() where workspace_id = 'timeout'");
    assert.equal(await claim("101"), undefined);
    const reconciliation = await claim();
    assert.equal(reconciliation.owner_marker, timeout.owner_marker);
    assert.equal(reconciliation.reserved_name, "Timeout");
    assert.ok(reconciliation.create_attempted_at);
    assert.equal(await permit(reconciliation, "Timeout v2"), false);
    assert.equal(await finish(reconciliation, null, "arbitrary reason"), false);
    await db.exec("update public.portal_displayr_workspace_groups set create_attempted_at = now() - interval '25 hours' where workspace_id = 'timeout'");
    assert.equal(await release(reconciliation), true);
    const expired = await workspace("timeout");
    assert.equal(expired.stage, "needs_attention");
    assert.equal(expired.reason, "group_creation_timeout");
    assert.equal(expired.reserved_name, "Timeout");
    assert.equal(expired.owner_marker, timeout.owner_marker);
    assert.equal(await claim(), undefined);

    await db.exec("insert into public.portal_companies values ('review', 'Review', 'brand')");
    await addPrimaryAdmin("review", "client_admin", "active");
    const review = await claim();
    assert.equal(await finish(review, null, "group_form_unavailable"), true);
    assert.equal((await workspace("review")).stage, "needs_attention");
    assert.equal((await workspace("review")).create_attempted_at, null);
    assert.equal(await claim(), undefined);

    await db.exec("delete from public.portal_companies where id = 'agency'");
    assert.equal(await workspace("agency"), undefined);
    await db.exec("reset role");
    await db.exec(migration);
    assert.equal((await workspace("brand")).displayr_group_id, "400");
    assert.equal((await workspace("brand")).owner_marker, queued.owner_marker);
  } finally {
    await db.close();
  }
});
