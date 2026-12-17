import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { once } from 'node:events';
import { createPilotService } from '../service.mjs';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}
async function fixture(t, { authorizationDelayMs = 0, authorizationCapacity = Infinity, now = Date.now, recordDashboardTimeout } = {}) {
  let activeChecks = 0;
  let decision = { userId: 'alice', sessionId: 'auth-session-one', expiresAt: now() + 60_000, dashboardPath: '/Dashboard?project_id=123', documentIds: ['123'] };
  let logins = 0;
  let upstreamRequests = 0;
  const upstream = http.createServer((req, res) => {
    upstreamRequests++;
    res.setHeader('Content-Type', 'text/plain');
    res.end(req.headers.cookie || 'missing');
  });
  const upstreamOrigin = await listen(upstream);
  const secret = 'test-control-secret-of-at-least-32-characters';
  const service = createPilotService({ gatewayOrigin: 'http://127.0.0.1:0', portalOrigin: 'http://127.0.0.1:4300', upstreamOrigin, controlSecret: secret, now, recordDashboardTimeout,
    broker: { getCookies: async id => { logins++; return [{ name: 'viewer', value: id, path: '/' }]; }, clear() {} },
    authorizeScope: async scope => {
      activeChecks++;
      try {
        if (activeChecks > authorizationCapacity) return null;
        if (authorizationDelayMs) await new Promise(resolve => setTimeout(resolve, authorizationDelayMs));
        return scope.accessToken === 'verified-test-token' ? decision : null;
      } finally { activeChecks--; }
    },
  });
  const control = await listen(service.control);
  const gateway = await listen(service.gateway.server);
  t.after(async () => { await service.close(); upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve)); });
  const launch = (overrides = {}, headers = {}, operation = 'launch') => fetch(`${control}/${operation}`, { method: 'POST', headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ accessToken: 'verified-test-token', companyId: 'company', dashboardSlug: 'report', ...overrides }) });
  return { gateway, launch, setDecision: value => { decision = value; }, getLogins: () => logins, getUpstreamRequests: () => upstreamRequests };
}

test('private launch requires server secret, rejects browser requests and unverified identity', async t => {
  const f = await fixture(t);
  assert.equal((await f.launch({}, { Authorization: 'Bearer wrong' })).status, 401);
  assert.equal((await f.launch({}, { Origin: 'http://127.0.0.1:4300' })).status, 401);
  assert.equal((await f.launch({ userId: 'admin' })).status, 400);
  assert.equal((await f.launch({ accessToken: 'invalid' })).status, 403);
  assert.equal(f.getLogins(), 0);
});

test('opaque launch opens authorized session, burns ticket and stops after revocation', async t => {
  const f = await fixture(t);
  const response = await f.launch();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(!JSON.stringify(body).includes('verified-test-token'));
  const launched = await fetch(f.gateway + body.launchPath, { redirect: 'manual' });
  assert.equal(launched.status, 303);
  const cookie = launched.headers.get('set-cookie').split(';')[0];
  assert.ok(!cookie.includes('alice'));
  const page = await fetch(f.gateway + '/Dashboard?project_id=123', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.equal(await page.text(), 'viewer=alice');
  assert.notEqual((await fetch(f.gateway + body.launchPath, { redirect: 'manual' })).status, 303);
  f.setDecision(null);
  assert.equal((await fetch(f.gateway + '/Dashboard?project_id=123', { headers: { Cookie: cookie } })).status, 403);
});

test('expired and external dashboard decisions fail closed', async t => {
  const f = await fixture(t);
  f.setDecision({ userId: 'alice', expiresAt: 0, dashboardPath: '/Dashboard?project_id=123', documentIds: [] });
  assert.equal((await f.launch()).status, 403);
  f.setDecision({ userId: 'alice', expiresAt: Date.now() + 60_000, dashboardPath: 'https://example.org/Dashboard?project_id=123', documentIds: [] });
  assert.equal((await f.launch()).status, 403);
  assert.equal(f.getLogins(), 0);
});

test('parallel resource loads do not overwhelm authorization and revocation still applies to the next request', async t => {
  const f = await fixture(t, { authorizationDelayMs: 20, authorizationCapacity: 4 });
  const launch = await (await f.launch()).json();
  const started = await fetch(f.gateway + launch.launchPath, { redirect: 'manual' });
  const cookie = started.headers.get('set-cookie').split(';')[0];
  const statuses = await Promise.all(Array.from({ length: 67 }, async () => {
    const response = await fetch(f.gateway + '/Dashboard?project_id=123', { headers: { Cookie: cookie } });
    await response.text();
    return response.status;
  }));
  assert.ok(statuses.every(status => status === 200), JSON.stringify(statuses));
  f.setDecision(null);
  assert.equal((await fetch(f.gateway + '/Dashboard?project_id=123', { headers: { Cookie: cookie } })).status, 403);
});


test('renewal control requires authorization and cannot cross portal auth sessions', async t => {
  const f = await fixture(t);
  const launch = await (await f.launch()).json();
  const started = await fetch(f.gateway + launch.launchPath, { redirect: 'manual' });
  const cookie = started.headers.get('set-cookie').split(';')[0];
  assert.equal((await f.launch({}, { Authorization: 'Bearer wrong' }, 'renew')).status, 401);
  const renewal = await (await f.launch({}, {}, 'renew')).json();
  assert.equal((await fetch(f.gateway + renewal.launchPath, { headers: { Cookie: cookie } })).status, 200);
  assert.equal(f.getLogins(), 1);
  f.setDecision({ userId: 'alice', sessionId: 'different-auth-session', expiresAt: Date.now() + 60_000, dashboardPath: '/Dashboard?project_id=123', documentIds: ['123'] });
  const other = await (await f.launch({}, {}, 'renew')).json();
  assert.equal((await fetch(f.gateway + other.launchPath, { headers: { Cookie: cookie } })).status, 403);
});

const TRACKED_VISIT = { dashboardSessionId: '110352d2-8c41-48ac-bdfd-cfeb2d905ad0' };
const OTHER_VISIT = { dashboardSessionId: 'd95d0a10-d8af-4a3a-a0c8-798f646a792e' };
const MINUTE = 60_000;

async function timeoutFixture(t, record = async () => true) {
  let currentTime = Date.parse('2026-12-17T00:00:00Z');
  const calls = [];
  const f = await fixture(t, {
    now: () => currentTime,
    recordDashboardTimeout: async payload => {
      calls.push(payload);
      return record(payload);
    },
  });
  const authorize = (overrides = {}) => f.setDecision({
    userId: 'alice',
    sessionId: 'auth-session-one',
    expiresAt: currentTime + 30 * MINUTE,
    dashboardPath: '/Dashboard?project_id=123',
    documentIds: ['123'],
    ...overrides,
  });
  authorize();
  return Object.assign(f, { calls, authorize, advance: minutes => { currentTime += minutes * MINUTE; } });
}

async function openVisit(f, scope = TRACKED_VISIT) {
  const ticket = await f.launch(scope);
  assert.equal(ticket.status, 200);
  const { launchPath } = await ticket.json();
  const page = await fetch(f.gateway + launchPath, { redirect: 'manual' });
  assert.equal(page.status, 303);
  return page.headers.get('set-cookie').split(';')[0];
}

async function renewVisit(f, scope = TRACKED_VISIT, cookie) {
  const ticket = await f.launch(scope, {}, 'renew');
  assert.equal(ticket.status, 200);
  const { launchPath } = await ticket.json();
  return fetch(f.gateway + launchPath, { headers: cookie ? { Cookie: cookie } : {} });
}

test('tracked visits require a validated ID and an authenticated portal session', async t => {
  const f = await timeoutFixture(t);
  assert.equal((await f.launch({ dashboardSessionId: 'not-a-visit' })).status, 400);
  assert.equal((await f.launch({ dashboardSessionId: '110352d2-8c41-38ac-bdfd-cfeb2d905ad0' }, {}, 'renew')).status, 400);
  f.authorize({ sessionId: undefined });
  assert.equal((await f.launch(TRACKED_VISIT)).status, 403);
  assert.equal((await f.launch(TRACKED_VISIT, {}, 'renew')).status, 403);
  assert.equal(f.getLogins(), 0);
  assert.deepEqual(f.calls, []);
});

test('late authorized renewal confirms the last gateway expiry without restoring the viewer', async t => {
  const f = await timeoutFixture(t);
  const cookie = await openVisit(f);
  f.advance(2);
  const renewed = await renewVisit(f, TRACKED_VISIT, cookie);
  assert.equal(renewed.status, 200);
  assert.match(await renewed.text(), /ecofocus-dashboard-renewed/);
  assert.ok(renewed.headers.get('set-cookie'));

  f.advance(14);
  assert.equal((await renewVisit(f)).status, 403);
  f.advance(2);
  const expiredPage = await fetch(f.gateway + '/Dashboard?project_id=123', { headers: { Cookie: cookie } });
  assert.equal(expiredPage.status, 401);
  assert.deepEqual(f.calls, []);

  const timeout = await renewVisit(f);
  assert.equal(timeout.status, 200);
  assert.match(timeout.headers.get('content-security-policy'), /script-src 'nonce-[^']+'; frame-ancestors http:\/\/127\.0\.0\.1:4300/);
  assert.equal(timeout.headers.get('cache-control'), 'no-store');
  assert.equal(timeout.headers.get('set-cookie'), null);
  const body = await timeout.text();
  assert.match(body, /ecofocus-dashboard-timed-out/);
  assert.doesNotMatch(body, /ecofocus-dashboard-renewed/);
  assert.deepEqual(f.calls, [{
    userId: 'alice', companyId: 'company', dashboardSlug: 'report',
    dashboardSessionId: TRACKED_VISIT.dashboardSessionId, timedOutAt: '2026-12-17T00:17:00.000Z',
  }]);
  assert.equal(f.getLogins(), 1);
  assert.equal(f.getUpstreamRequests(), 0);
});

test('late renewal rejects unrelated or unverifiable visits, cookies and authorization', async t => {
  const f = await timeoutFixture(t);
  await openVisit(f);
  await openVisit(f, {});
  f.advance(16);
  assert.equal((await renewVisit(f, {})).status, 403);
  assert.equal((await renewVisit(f, TRACKED_VISIT, 'ef_gateway_session=')).status, 403);
  assert.equal((await renewVisit(f, OTHER_VISIT)).status, 403);
  assert.equal((await renewVisit(f, { ...TRACKED_VISIT, companyId: 'different-company' })).status, 403);

  f.authorize({ dashboardPath: '/Dashboard?project_id=456', documentIds: ['456'] });
  assert.equal((await renewVisit(f)).status, 403);
  f.authorize({ documentIds: ['123', '456'] });
  assert.equal((await renewVisit(f)).status, 403);
  f.authorize({ sessionId: 'different-auth-session' });
  assert.equal((await renewVisit(f)).status, 403);
  assert.deepEqual(f.calls, []);

  f.authorize();
  const unrelatedCookie = await openVisit(f, OTHER_VISIT);
  assert.equal((await renewVisit(f, TRACKED_VISIT, unrelatedCookie)).status, 403);
  const control = await f.launch(TRACKED_VISIT, {}, 'renew');
  assert.equal(control.status, 200);
  const renewal = await control.json();
  f.setDecision(null);
  assert.equal((await fetch(f.gateway + renewal.launchPath)).status, 403);
  assert.deepEqual(f.calls, []);
});

test('an observed revocation cannot later be reported as a dashboard timeout', async t => {
  const f = await timeoutFixture(t);
  const cookie = await openVisit(f);
  f.advance(2);
  f.setDecision(null);
  assert.equal((await fetch(f.gateway + '/Dashboard?project_id=123', { headers: { Cookie: cookie } })).status, 403);

  f.advance(14);
  f.authorize();
  assert.equal((await renewVisit(f)).status, 403);
  assert.deepEqual(f.calls, []);
});

test('a timeout acknowledgment requires a persisted result and can be retried', async t => {
  let persisted = false;
  const f = await timeoutFixture(t, async () => persisted);
  await openVisit(f);
  f.advance(16);

  const failed = await renewVisit(f);
  assert.ok(failed.status >= 400);
  assert.equal(failed.headers.get('set-cookie'), null);
  assert.doesNotMatch(await failed.text(), /ecofocus-dashboard-timed-out/);
  assert.equal(f.calls.length, 1);

  persisted = true;
  const success = await renewVisit(f);
  assert.equal(success.status, 200);
  assert.match(await success.text(), /ecofocus-dashboard-timed-out/);
  assert.equal(success.headers.get('set-cookie'), null);
  assert.deepEqual(f.calls, [f.calls[0], f.calls[0]]);
  const repeated = await renewVisit(f);
  assert.match(await repeated.text(), /ecofocus-dashboard-timed-out/);
  assert.equal(f.calls.length, 2);
  assert.equal(f.getLogins(), 1);
  assert.equal(f.getUpstreamRequests(), 0);
});
