import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
const db = new PGlite();
await db.exec(
  "create role anon;create role authenticated;create role service_role bypassrls;",
);
await db.exec(
  await readFile(
    new URL(
      "../../../supabase/migrations/20260929192356_displayr_automatic_provisioning.sql",
      import.meta.url,
    ),
    "utf8",
  ),
);
await db.exec(`
  insert into portal_displayr_provisioning
    (user_id, email, credential_ciphertext, stage, reason, created_at, invite_attempted_at)
  values
    ('expired', 'expired@example.org', 'encrypted-expired',
      'needs_attention', 'provisioning_timeout', now() - interval '3 days',
      now() - interval '3 days' + interval '20 minutes'),
    ('regular', 'regular@example.org', 'encrypted-regular',
      'invitation_pending', 'invitation_retry_requested', now(), now()),
    ('ordinary-timeout', 'timeout@example.org', 'encrypted-timeout',
      'queued', null, now() - interval '3 days', null);
`);
const originalInvitation = async () =>
  (
    await db.query(`
    select created_at, invite_attempted_at, email, credential_ciphertext
    from portal_displayr_provisioning where user_id = 'expired'
  `)
  ).rows[0];
const original = await originalInvitation();
const recoveryMigration = await readFile(
  new URL(
    "../../../supabase/migrations/20261215182229_displayr_expired_invitation_recovery.sql",
    import.meta.url,
  ),
  "utf8",
);
await db.exec(recoveryMigration);
await db.exec(recoveryMigration);
await db.exec(
  "insert into portal_displayr_provisioning(user_id,email,credential_ciphertext) values('u','fixture@example.org','encrypted-fixture')",
);
const rpc = async (sql, values = []) =>
  (await db.query(sql, values)).rows[0].result;
const claim = (userId = "u") =>
  rpc("select portal_displayr_claim_provisioning($1) as result", [userId]);
const lease = await claim();
assert(lease);
assert.equal(await claim(), null);
assert.equal(
  await rpc(
    "select portal_displayr_advance_provisioning('u',$1,'queued','ready',null) as result",
    [lease],
  ),
  false,
);
assert.equal(
  await rpc(
    "select portal_displayr_advance_provisioning('u',$1,'queued','invitation_pending',null) as result",
    [lease],
  ),
  true,
);
assert.equal(
  await rpc(
    "select portal_displayr_provisioning_permit('u',$1,'invite') as result",
    [lease],
  ),
  true,
);
assert.equal(
  await rpc(
    "select portal_displayr_provisioning_permit('u',$1,'invite') as result",
    [lease],
  ),
  false,
);
await db.exec(
  "update portal_displayr_provisioning set lease_until=now()-interval '1 second'",
);
assert.equal(
  await rpc(
    "select portal_displayr_advance_provisioning('u',$1,'invitation_pending','activation_pending',null) as result",
    [lease],
  ),
  false,
);
const newer = await claim();
assert(newer);
assert.notEqual(newer, lease);
assert.equal(
  await rpc("select portal_displayr_release_provisioning('u',$1) as result", [
    lease,
  ]),
  false,
);
assert.equal(
  await rpc(
    "select portal_displayr_provisioning_permit('u',$1,'invite') as result",
    [newer],
  ),
  false,
);
assert.equal(
  await rpc(
    "select portal_displayr_advance_provisioning('u',$1,'invitation_pending','activation_pending',null) as result",
    [newer],
  ),
  true,
);
assert.equal(
  await rpc(
    "select portal_displayr_advance_provisioning('u',$1,'activation_pending','credentials_verified',null) as result",
    [newer],
  ),
  false,
);
assert.equal(
  await rpc(
    "select portal_displayr_provisioning_identity('u',$1,'123') as result",
    [newer],
  ),
  true,
);
assert.equal(
  await rpc(
    "select portal_displayr_provisioning_identity('u',$1,'456') as result",
    [newer],
  ),
  false,
);
assert.equal(
  await rpc(
    "select portal_displayr_advance_provisioning('u',$1,'activation_pending','credentials_verified',null) as result",
    [newer],
  ),
  true,
);
const resumeInvitation = () =>
  rpc("select portal_displayr_resume_invitation('expired') as result");
const retryPermit = (userId, leaseId) =>
  rpc(
    "select portal_displayr_provisioning_permit_invite_retry($1, $2) as result",
    [userId, leaseId],
  );
const release = (userId, leaseId) =>
  rpc("select portal_displayr_release_provisioning($1, $2) as result", [
    userId,
    leaseId,
  ]);
const invitationState = async (userId) =>
  (
    await db.query(
      `
    select stage, reason, recovery_requested_at, recovery_invite_attempted_at
    from portal_displayr_provisioning where user_id = $1
  `,
      [userId],
    )
  ).rows[0];

for (const role of ["anon", "authenticated"]) {
  await db.exec(`set role ${role}`);
  await assert.rejects(db.query("select * from portal_displayr_provisioning"), {
    code: "42501",
  });
  await assert.rejects(claim(), { code: "42501" });
  await assert.rejects(resumeInvitation(), { code: "42501" });
  await assert.rejects(retryPermit("expired", newer), { code: "42501" });
  await db.exec("reset role");
}

await db.exec("set role service_role");
assert.equal(await claim("expired"), null);
for (const [reserved, restored] of [
  ["activation_attempted_at = now()", "activation_attempted_at = null"],
  ["displayr_user_id = '456'", "displayr_user_id = null"],
  [
    "lease_id = gen_random_uuid(), lease_until = now() + interval '1 minute'",
    "lease_id = null, lease_until = null",
  ],
]) {
  await db.exec(
    `update portal_displayr_provisioning set ${reserved} where user_id = 'expired'`,
  );
  assert.equal(await resumeInvitation(), false);
  assert.equal((await invitationState("expired")).recovery_requested_at, null);
  await db.exec(
    `update portal_displayr_provisioning set ${restored} where user_id = 'expired'`,
  );
}

assert.deepEqual(
  (await Promise.all([resumeInvitation(), resumeInvitation()])).sort(),
  [false, true],
);
const reopened = await invitationState("expired");
assert.equal(reopened.stage, "invitation_pending");
assert.equal(reopened.reason, "invitation_retry_requested");
assert(reopened.recovery_requested_at > original.created_at);
assert.equal(reopened.recovery_invite_attempted_at, null);
assert.deepEqual(await originalInvitation(), original);

const recoveryLease = await claim("expired");
assert(recoveryLease);
assert.equal(await retryPermit("expired", newer), false);
for (const [blocked, restored] of [
  ["stage = 'activation_pending'", "stage = 'invitation_pending'"],
  ["reason = null", "reason = 'invitation_retry_requested'"],
  [
    "lease_until = now() - interval '1 second'",
    "lease_until = now() + interval '5 minutes'",
  ],
  [
    "recovery_requested_at = now() - interval '25 hours'",
    "recovery_requested_at = $1",
  ],
]) {
  await db.exec(
    `update portal_displayr_provisioning set ${blocked} where user_id = 'expired'`,
  );
  assert.equal(await retryPermit("expired", recoveryLease), false);
  assert.equal(
    (await invitationState("expired")).recovery_invite_attempted_at,
    null,
  );
  await db.query(
    `update portal_displayr_provisioning set ${restored} where user_id = 'expired'`,
    restored.includes("$1") ? [reopened.recovery_requested_at] : [],
  );
}

assert.deepEqual(
  (
    await Promise.all([
      retryPermit("expired", recoveryLease),
      retryPermit("expired", recoveryLease),
    ])
  ).sort(),
  [false, true],
);
const attempted = await invitationState("expired");
assert.equal(attempted.reason, "invitation_retry_attempted");
assert.deepEqual(
  attempted.recovery_requested_at,
  reopened.recovery_requested_at,
);
assert(
  attempted.recovery_invite_attempted_at >= reopened.recovery_requested_at,
);
assert.deepEqual(await originalInvitation(), original);

assert.equal(await release("expired", recoveryLease), true);
assert.deepEqual(await invitationState("expired"), attempted);
await db.exec(`
  update portal_displayr_provisioning
  set recovery_requested_at = now() - interval '25 hours', next_attempt_at = now()
  where user_id = 'expired'
`);
const lateLease = await claim("expired");
assert(lateLease);
assert.equal(await release("expired", lateLease), true);
const expiredAgain = await invitationState("expired");
assert.equal(expiredAgain.stage, "needs_attention");
assert.equal(expiredAgain.reason, "provisioning_timeout");
assert.deepEqual(
  expiredAgain.recovery_invite_attempted_at,
  attempted.recovery_invite_attempted_at,
);
assert.equal(await resumeInvitation(), false);
assert.deepEqual(await originalInvitation(), original);

const regularLease = await claim("regular");
assert(regularLease);
assert.equal(await retryPermit("regular", regularLease), true);
assert.equal(await retryPermit("regular", regularLease), false);
assert.equal(await release("regular", regularLease), true);
assert.deepEqual(await invitationState("regular"), {
  stage: "invitation_pending",
  reason: "invitation_retry_attempted",
  recovery_requested_at: null,
  recovery_invite_attempted_at: null,
});
const timeoutLease = await claim("ordinary-timeout");
assert(timeoutLease);
assert.equal(await release("ordinary-timeout", timeoutLease), true);
assert.equal(
  (await invitationState("ordinary-timeout")).reason,
  "provisioning_timeout",
);
await db.exec("reset role");
await db.close();
console.log(
  "Provisioning leases, permits, invitation recovery, identity fences and browser denial passed",
);
