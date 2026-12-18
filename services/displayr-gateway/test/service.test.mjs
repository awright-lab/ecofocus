import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { once } from 'node:events';
import { AUTHORIZATION_UNAVAILABLE } from '../../../experiments/displayr-gateway/gateway.mjs';
import { createPilotService } from '../service.mjs';
import { createSessionBroker } from '../session-broker.mjs';

const dashboardPath = '/Dashboard?project_id=123';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}
async function fixture(t, { authorizationDelayMs = 0, authorizationCapacity = Infinity, viewerCookie = (id) => id, assetOrigins = [] } = {}) {
  let time = Date.now();
  let activeChecks = 0;
  const initialDecision = { userId: 'alice', sessionId: 'auth-session-one', expiresAt: time + 60_000, dashboardPath, documentIds: ['123'] };
  let decision = initialDecision;
  const logins = [];
  let upstreamRequests = 0;
  let upstreamHook;
  const upstream = http.createServer(async (req, res) => {
    upstreamRequests++;
    res.statusCode = await upstreamHook?.(req) ?? 200;
    res.setHeader('Content-Type', 'text/plain');
    res.end(req.headers.cookie || 'missing');
  });
  const upstreamOrigin = await listen(upstream);
  const secret = 'test-control-secret-of-at-least-32-characters';
  const broker = createSessionBroker({
    now: () => time,
    authenticate: async (id) => {
      logins.push(id);
      const value = await viewerCookie(id, logins.filter((viewer) => viewer === id).length);
      return [{ name: 'viewer', value, path: '/' }];
    },
  });
  const service = createPilotService({ gatewayOrigin: 'http://127.0.0.1:0', portalOrigin: 'http://127.0.0.1:4300', upstreamOrigin, controlSecret: secret,
    now: () => time, broker, assetOrigins,
    authorizeScope: async scope => {
      activeChecks++;
      try {
        if (activeChecks > authorizationCapacity) return null;
        if (authorizationDelayMs) await new Promise(resolve => setTimeout(resolve, authorizationDelayMs));
        if (scope.accessToken === 'verified-bob-token') return { ...initialDecision, userId: 'bob', sessionId: 'auth-session-bob' };
        if (scope.accessToken !== 'verified-test-token') return null;
        return typeof decision === 'function' ? await decision() : decision;
      } finally { activeChecks--; }
    },
  });
  const control = await listen(service.control);
  const gateway = await listen(service.gateway.server);
  t.after(async () => { await service.close(); upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve)); });
  const launch = (overrides = {}, headers = {}, operation = 'launch') => fetch(`${control}/${operation}`, { method: 'POST', headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ accessToken: 'verified-test-token', companyId: 'company', dashboardSlug: 'report', ...overrides }) });
  return {
    gateway, launch,
    setDecision: value => { decision = value; },
    restoreDecision: () => { decision = initialDecision; },
    advanceTime: delta => { time += delta; },
    setUpstreamHook: hook => { upstreamHook = hook; },
    getLogins: (id) => id ? logins.filter((viewer) => viewer === id).length : logins.length,
    getUpstreamRequests: () => upstreamRequests,
  };
}

async function startSession(fixture, overrides = {}) {
  const launch = await fixture.launch(overrides);
  assert.equal(launch.status, 200);
  const { launchPath } = await launch.json();
  const started = await fetch(fixture.gateway + launchPath, { redirect: 'manual' });
  assert.equal(started.status, 303);
  return started.headers.get('set-cookie').split(';')[0];
}

async function assertAuthorizationUnavailable(response) {
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('x-ecofocus-gateway-error'), 'AUTHORIZATION_UNAVAILABLE');
  assert.match(response.headers.get('server-timing') || '', /^ecofocus-gateway-authorization(?:;|$)/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('set-cookie'), null);
  assert.doesNotMatch(await response.text(), /viewer=alice/);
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
  f.restoreDecision();
  const upstreamRequests = f.getUpstreamRequests();
  assert.equal((await fetch(f.gateway + '/Dashboard?project_id=123', { headers: { Cookie: cookie } })).status, 403);
  assert.equal(f.getUpstreamRequests(), upstreamRequests);
});

test('an upstream 401 refreshes only the rejected viewer snapshot on the next authorized launch', { timeout: 8_000 }, async t => {
  const freshStarted = Promise.withResolvers();
  const releaseFresh = Promise.withResolvers();
  const oldRequestStarted = Promise.withResolvers();
  const releaseOldRequest = Promise.withResolvers();
  t.after(() => { releaseFresh.resolve(); releaseOldRequest.resolve(); });
  const f = await fixture(t, {
    viewerCookie: async (id, attempt) => {
      if (id === 'alice' && attempt === 2) {
        freshStarted.resolve();
        await releaseFresh.promise;
      }
      return `${id}-${attempt}`;
    },
  });
  f.setUpstreamHook(async (req) => {
    if (req.url === '/late-upstream-denial') {
      oldRequestStarted.resolve();
      await releaseOldRequest.promise;
      return 401;
    }
    return req.url === '/upstream-denial' ? 401 : 200;
  });
  const old = await startSession(f);
  const bob = await startSession(f, { accessToken: 'verified-bob-token' });
  const request = (path, cookie) => fetch(f.gateway + path, { headers: { Cookie: cookie } });
  const renewal = await (await f.launch({}, {}, 'renew')).json();
  assert.equal((await request(renewal.launchPath, old)).status, 200);
  assert.equal(f.getLogins('alice'), 1);

  const lateDenial = request('/late-upstream-denial', old);
  await oldRequestStarted.promise;
  const originalRequests = f.getUpstreamRequests();
  const denied = await request('/upstream-denial', old);
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('x-ecofocus-gateway-error'), 'UPSTREAM_UNAUTHORIZED');
  assert.equal(await denied.text(), 'viewer=alice-1');
  assert.equal(f.getUpstreamRequests(), originalRequests + 1);
  assert.equal(f.getLogins('alice'), 1);
  assert.equal((await f.launch({ accessToken: 'invalid' })).status, 403);
  assert.equal(f.getLogins('alice'), 1);

  const concurrent = Promise.all([startSession(f), startSession(f)]);
  await freshStarted.promise;
  assert.equal((await request('/upstream-denial', old)).status, 401);
  releaseFresh.resolve();
  const fresh = await concurrent;
  for (const cookie of fresh) assert.equal(await (await request(dashboardPath, cookie)).text(), 'viewer=alice-2');
  assert.equal(f.getLogins('alice'), 2);

  releaseOldRequest.resolve();
  assert.equal((await lateDenial).status, 401);
  assert.equal(await (await request(dashboardPath, await startSession(f))).text(), 'viewer=alice-2');
  assert.equal(await (await request(dashboardPath, bob)).text(), 'viewer=bob-1');
  assert.equal(await (await request(dashboardPath, await startSession(f, { accessToken: 'verified-bob-token' }))).text(), 'viewer=bob-1');
  assert.equal(f.getLogins('alice'), 2);
  assert.equal(f.getLogins('bob'), 1);
});

test('unverified, gateway and asset 401s and upstream 403s do not discard viewer cookies', async t => {
  const asset = http.createServer((_req, res) => res.writeHead(401).end());
  const assetOrigin = await listen(asset);
  t.after(async () => { asset.closeAllConnections(); await new Promise(resolve => asset.close(resolve)); });
  const f = await fixture(t, { assetOrigins: [assetOrigin] });
  const cookie = await startSession(f);
  const request = (path) => fetch(f.gateway + path, { headers: { Cookie: cookie } });
  assert.equal((await fetch(f.gateway + dashboardPath)).status, 401);
  assert.equal((await request('/__gateway/assets/0/library.js')).status, 401);
  f.setUpstreamHook(() => 403);
  assert.equal((await request(dashboardPath)).status, 403);
  f.setUpstreamHook(() => { f.setDecision(AUTHORIZATION_UNAVAILABLE); return 401; });
  await assertAuthorizationUnavailable(await request(dashboardPath));
  f.restoreDecision();
  f.setUpstreamHook(null);
  const fresh = await startSession(f);
  assert.equal(await (await fetch(f.gateway + dashboardPath, { headers: { Cookie: fresh } })).text(), 'viewer=alice');
  assert.equal(f.getLogins(), 1);
});

test('temporary pre-request authorization failure preserves the cookie and sends no upstream request', async t => {
  const f = await fixture(t);
  const cookie = await startSession(f);
  f.setDecision(AUTHORIZATION_UNAVAILABLE);
  await assertAuthorizationUnavailable(await fetch(f.gateway + dashboardPath, { headers: { Cookie: cookie } }));
  assert.equal(f.getUpstreamRequests(), 0);

  f.restoreDecision();
  const recovered = await fetch(f.gateway + dashboardPath, { headers: { Cookie: cookie } });
  assert.equal(recovered.status, 200);
  assert.equal(await recovered.text(), 'viewer=alice');
  assert.equal(f.getLogins(), 1);
  assert.equal(f.getUpstreamRequests(), 1);
});

test('temporary authorization failure after an upstream POST withholds the response and does not replay', async t => {
  const f = await fixture(t);
  const cookie = await startSession(f);
  f.setUpstreamHook(() => f.setDecision(AUTHORIZATION_UNAVAILABLE));
  const response = await fetch(f.gateway + dashboardPath, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: f.gateway, 'Content-Type': 'application/json' },
    body: JSON.stringify({ project_id: '123' }),
  });
  await assertAuthorizationUnavailable(response);
  assert.equal(f.getUpstreamRequests(), 1);

  f.setUpstreamHook(null);
  f.restoreDecision();
  const recovered = await fetch(f.gateway + dashboardPath, { headers: { Cookie: cookie } });
  assert.equal(recovered.status, 200);
  assert.equal(await recovered.text(), 'viewer=alice');
  assert.equal(f.getLogins(), 1);
  assert.equal(f.getUpstreamRequests(), 2);
});

test('temporary unavailability cannot extend a lease that expires during the authorization check', async t => {
  const f = await fixture(t);
  const cookie = await startSession(f);
  const entered = Promise.withResolvers();
  const authorization = Promise.withResolvers();
  f.setDecision(() => {
    entered.resolve();
    return authorization.promise;
  });
  const pending = fetch(f.gateway + dashboardPath, { headers: { Cookie: cookie } });
  await entered.promise;
  f.advanceTime(60_000);
  authorization.resolve(AUTHORIZATION_UNAVAILABLE);
  assert.equal((await pending).status, 403);
  f.setDecision({ userId: 'alice', sessionId: 'auth-session-one', expiresAt: Date.now() + 120_000, dashboardPath, documentIds: ['123'] });
  assert.equal((await fetch(f.gateway + dashboardPath, { headers: { Cookie: cookie } })).status, 403);
  assert.equal(f.getUpstreamRequests(), 0);
});

test('temporary launch and renewal unavailability does not issue tickets or replace the viewer', async t => {
  const f = await fixture(t);
  f.setDecision(AUTHORIZATION_UNAVAILABLE);
  for (const operation of ['launch', 'renew']) {
    const unavailable = await f.launch({}, {}, operation);
    assert.equal(unavailable.status, 503);
    assert.equal((await unavailable.json()).launchPath, undefined);
  }
  assert.equal(f.getLogins(), 0);

  f.restoreDecision();
  const cookie = await startSession(f);
  const renewal = await f.launch({}, {}, 'renew');
  assert.equal(renewal.status, 200);
  const { launchPath } = await renewal.json();
  f.setDecision(AUTHORIZATION_UNAVAILABLE);
  await assertAuthorizationUnavailable(await fetch(f.gateway + launchPath, { headers: { Cookie: cookie } }));
  f.restoreDecision();
  assert.equal((await fetch(f.gateway + launchPath, { headers: { Cookie: cookie } })).status, 401);
  const fresh = await (await f.launch({}, {}, 'renew')).json();
  const renewed = await fetch(f.gateway + fresh.launchPath, { headers: { Cookie: cookie } });
  assert.equal(renewed.status, 200);
  assert.equal(renewed.headers.get('set-cookie').split(';')[0], cookie);
  assert.equal(f.getLogins(), 1);
  assert.equal(f.getUpstreamRequests(), 0);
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
