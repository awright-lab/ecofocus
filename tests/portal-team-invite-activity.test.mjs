import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient } from "@supabase/supabase-js";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["lib/portal/data.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  plugins: [{
    name: "team-invite-activity-fixture",
    setup(plugin) {
      plugin.onResolve({ filter: /^@\/lib\/supabase\/server$/ }, () => ({ path: "db", namespace: "fixture" }));
      plugin.onResolve({ filter: /^@\/lib\/portal\/dev-auth$/ }, () => ({ path: "auth", namespace: "fixture" }));
      plugin.onLoad({ filter: /^db$/, namespace: "fixture" }, () => ({
        contents: "export const getServiceSupabase = () => globalThis.teamInviteActivityFixture;",
      }));
      plugin.onLoad({ filter: /^auth$/, namespace: "fixture" }, () => ({
        contents: "export const getPortalDevUsageOverrideFromCookies = () => null;",
      }));
    },
  }],
});
const { findPortalTeamInviteForMember, getPortalTeamInvitesByCompany } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`
);

test("pending teammates can open older invite records in their workspace", async (t) => {
  const workspace = "client-workspace";
  const recent = { id: "current", email: "current@fixture.example" };
  const older = { id: "older", email: "older@fixture.example" };
  const legacy = { id: "legacy", email: "legacy@fixture.example" };
  const requests = [];

  function invite(id, member, { userId = member.id, status = "sent", day = "18" } = {}) {
    return {
      id,
      company_id: workspace,
      invited_user_id: userId,
      invited_email: member.email,
      delivery_status: status,
      created_at: `2026-12-${day}T12:00:00Z`,
    };
  }

  globalThis.teamInviteActivityFixture = createClient("https://fixture.example", "fixture-key", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: {
      fetch: async (url) => {
        const request = new URL(url);
        requests.push(request);
        const userId = request.searchParams.get("invited_user_id");
        if (userId === "eq.older") {
          return Response.json([invite("older-failed", older, { status: "failed", day: "05" })]);
        }
        if (userId === "eq.legacy") return Response.json([]);
        if (userId === "is.null") {
          return Response.json([invite("legacy-manual", legacy, { userId: null, status: "manual_only", day: "06" })]);
        }
        return Response.json([invite("current-sent", recent), invite("different-account", older, { userId: "different-user" })]);
      },
    },
  });
  t.after(() => { delete globalThis.teamInviteActivityFixture; });

  const activity = await getPortalTeamInvitesByCompany(workspace, Promise.resolve([recent, older, legacy]));
  assert.deepEqual(activity.map(({ id }) => id), ["current-sent", "different-account", "legacy-manual", "older-failed"]);
  assert.equal(findPortalTeamInviteForMember(activity, recent)?.deliveryStatus, "sent");
  assert.equal(findPortalTeamInviteForMember(activity, older)?.deliveryStatus, "failed");
  assert.equal(findPortalTeamInviteForMember(activity, legacy)?.deliveryStatus, "manual_only");
  assert.equal(findPortalTeamInviteForMember(activity, { ...older, id: "wrong-id" }), undefined);
  assert.equal(requests.length, 4);
  assert.ok(requests.every(({ searchParams }) => searchParams.get("company_id") === `eq.${workspace}`));
  assert.equal(requests[0].searchParams.get("limit"), "20");
  assert.ok(requests.slice(1).every(({ searchParams }) => searchParams.get("limit") === "1"));
  assert.equal(requests.find(({ searchParams }) => searchParams.get("invited_user_id") === "is.null")
    ?.searchParams.get("invited_email"), `eq.${legacy.email}`);
});
