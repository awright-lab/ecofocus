import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';

const origin = 'https://fixture.supabase.co';
const tokenPath = '/rest/v1/portal_password_setup_tokens';
const token = 'fixture-one-time-setup-token';
const email = 'pilot@example.com';
const password = 'fixture-password';
const profile = { id: 'portal-user', email, name: 'Pilot', company_id: 'pilot-workspace', role: 'client_user', status: 'active' };
const authUser = { id: '00000000-0000-4000-8000-000000000001', email };
const hash = value => createHash('sha256').update(value).digest('hex');

const { outputText } = ts.transpileModule(readFileSync(new URL('../lib/portal/provisioning.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});

function loadSetup({ concurrent = false } = {}) {
  const record = {
    id: 'fixture-token-record',
    user_id: profile.id,
    email,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    consumed_at: null,
  };
  const operations = [];
  const bothReads = Promise.withResolvers();
  let tokenReads = 0;
  let authWrites = 0;

  const admin = createClient(origin, 'fixture-service-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (uri, request) => {
      const url = new URL(uri);
      assert.equal(url.origin, origin);
      operations.push(`${request.method} ${url.pathname}`);

      if (url.pathname === tokenPath && request.method === 'GET') {
        if (url.searchParams.get('token_hash') !== `eq.${hash(token)}`) return Response.json([]);
        const rows = [{ ...record }];
        if (concurrent) {
          tokenReads += 1;
          if (tokenReads === 2) bothReads.resolve();
          await bothReads.promise;
        }
        return Response.json(rows);
      }

      if (url.pathname === tokenPath && request.method === 'PATCH') {
        const { consumed_at: claimedAt } = JSON.parse(request.body);
        assert.equal(url.searchParams.get('id'), `eq.${record.id}`);
        assert.equal(url.searchParams.get('consumed_at'), 'is.null');
        assert.equal(url.searchParams.get('expires_at'), `gt.${claimedAt}`);
        if (record.consumed_at || record.expires_at <= claimedAt) {
          return Response.json({ code: 'PGRST116', details: 'The result contains 0 rows' }, { status: 406 });
        }
        record.consumed_at = claimedAt;
        return Response.json({ id: record.id });
      }

      if (url.pathname === '/rest/v1/portal_users' && request.method === 'GET') {
        assert.ok(url.searchParams.get('id') === `eq.${profile.id}` || url.searchParams.get('email') === `ilike.${email}`);
        return Response.json([profile]);
      }

      if (url.pathname === '/auth/v1/admin/users' && request.method === 'GET') {
        return Response.json({ users: [authUser] });
      }

      assert.equal(`${request.method} ${url.pathname}`, `PUT /auth/v1/admin/users/${authUser.id}`);
      assert.ok(record.consumed_at);
      assert.equal(JSON.parse(request.body).password, password);
      authWrites += 1;
      return Response.json({ user: authUser });
    } },
  });

  const exports = {};
  runInNewContext(outputText, {
    exports,
    require(name) {
      if (name === 'crypto') return { createHash };
      assert.equal(name, '@/lib/supabase/server');
      return { getServiceSupabase: () => admin };
    },
  });
  return { setPortalUserPassword: exports.setPortalUserPassword, operations, countAuthWrites: () => authWrites };
}

test('invalid password setup tokens stop before portal profile and Auth operations', async () => {
  const { setPortalUserPassword, operations } = loadSetup();

  await assert.rejects(setPortalUserPassword(email, password, 'wrong-fixture-token'), /invalid or has expired/);
  await assert.rejects(setPortalUserPassword('other@example.com', password, token), /invalid or has expired/);
  assert.deepEqual(operations, [`GET ${tokenPath}`, `GET ${tokenPath}`]);
});

test('two concurrent submits that saw the same unused token permit only one Auth password write', { timeout: 3000 }, async () => {
  const { setPortalUserPassword, operations, countAuthWrites } = loadSetup({ concurrent: true });
  const results = await Promise.allSettled([
    setPortalUserPassword(email, password, token),
    setPortalUserPassword(email, password, token),
  ]);

  const errors = results.filter(result => result.status === 'rejected').map(result => result.reason.message);
  assert.deepEqual(results.map(result => result.status).sort(), ['fulfilled', 'rejected'], errors.join('\n'));
  const success = results.find(result => result.status === 'fulfilled');
  assert.equal(success.value.userId, profile.id);
  assert.match(results.find(result => result.status === 'rejected').reason.message, /expired or already been used/);
  assert.equal(operations.filter(operation => operation === `PATCH ${tokenPath}`).length, 2);
  assert.equal(countAuthWrites(), 1);
});
