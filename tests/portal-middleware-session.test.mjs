import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { createServerClient } from '@supabase/ssr';
import { NextRequest, NextResponse } from 'next/server.js';
import ts from 'typescript';

const portalHost = 'portal.ecofocusresearch.com';
const supabaseUrl = 'https://fixture.supabase.co';
const sessionCookie = 'sb-fixture-auth-token';
const user = { id: 'fixture-user', aud: 'authenticated', role: 'authenticated' };

function session(name, expiresIn) {
  return {
    access_token: `fixture-${name}-access-token`,
    refresh_token: `fixture-${name}-refresh-token`,
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + expiresIn,
    token_type: 'bearer',
    user,
  };
}

const expiredSession = session('expired', -3600);
const refreshedSession = session('refreshed', 3600);
const expiredCookie = `base64-${Buffer.from(JSON.stringify(expiredSession)).toString('base64url')}`;
const cookieSplit = Math.floor(expiredCookie.length / 2);
const staleCookies = [
  `${sessionCookie}.0=${expiredCookie.slice(0, cookieSplit)}`,
  `${sessionCookie}.1=${expiredCookie.slice(cookieSplit)}`,
];

function load(path, modules = {}) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, {
    exports,
    require(name) {
      assert.ok(Object.hasOwn(modules, name), `unexpected middleware import ${name}`);
      return modules[name];
    },
    process: { env: { SUPABASE_URL: supabaseUrl, SUPABASE_ANON_KEY: 'fixture-anon-key' } },
    Error,
    Headers,
    URL,
    console,
  });
  return exports;
}

function loadMiddleware({ denyRefresh = false } = {}) {
  let authClientsCreated = 0;
  const authCalls = [];
  const authFetch = async (url, request) => {
    const target = new URL(url);
    assert.equal(target.origin, supabaseUrl);
    authCalls.push(target.pathname);
    if (target.pathname === '/auth/v1/token') {
      assert.equal(request.method, 'POST');
      assert.equal(target.searchParams.get('grant_type'), 'refresh_token');
      assert.equal(JSON.parse(request.body).refresh_token, expiredSession.refresh_token);
      return denyRefresh
        ? Response.json({ error_code: 'refresh_token_not_found', message: 'Expired test session' }, { status: 400 })
        : Response.json(refreshedSession);
    }

    assert.equal(target.pathname, '/auth/v1/user');
    assert.equal(new Headers(request.headers).get('authorization'), `Bearer ${refreshedSession.access_token}`);
    return Response.json(user);
  };
  const { middleware } = load('middleware.ts', {
    'next/server': { NextRequest, NextResponse },
    '@supabase/ssr': {
      createServerClient(url, key, options) {
        authClientsCreated += 1;
        return createServerClient(url, key, { ...options, global: { ...options.global, fetch: authFetch } });
      },
    },
    '@/lib/portal/host': load('lib/portal/host.ts'),
    '@/lib/portal/session': load('lib/portal/session.ts'),
    '@/lib/portal/displayr-gateway-config': { getDisplayrGatewayOrigin: () => null },
  });
  return {
    middleware,
    authCalls,
    get authClientsCreated() {
      return authClientsCreated;
    },
  };
}

function request(path) {
  return new NextRequest(`https://${portalHost}${path}`, {
    headers: { host: portalHost, cookie: [...staleCookies, 'portal-preference=compact'].join('; ') },
  });
}

function assertBrowserCookieCleanup(response) {
  for (const chunk of ['.0', '.1']) {
    const cleared = response.cookies.get(`${sessionCookie}${chunk}`);
    assert.equal(cleared?.value, '');
    assert.equal(cleared.path, '/');
    assert.equal(cleared.domain, '.ecofocusresearch.com');
    assert.ok(cleared.maxAge === 0 || cleared.expires?.getTime() === 0);
  }
}

function assertRefreshedBrowserCookies(response) {
  const refreshed = response.cookies.get(sessionCookie);
  assert.ok(refreshed?.value.startsWith('base64-'));
  const decoded = JSON.parse(Buffer.from(refreshed.value.slice('base64-'.length), 'base64url'));
  assert.equal(decoded.refresh_token, refreshedSession.refresh_token);
  assert.equal(refreshed.path, '/');
  assert.equal(refreshed.domain, '.ecofocusresearch.com');
  assert.equal(refreshed.sameSite, 'lax');
  assertBrowserCookieCleanup(response);
  return refreshed.value;
}

function assertSameRequestRefresh(response, refreshedCookie) {
  assert.ok(response.headers.get('x-middleware-override-headers')?.split(',').includes('cookie'));
  const cookie = response.headers.get('x-middleware-request-cookie');
  const downstream = new NextRequest(`https://${portalHost}/portal/home`, { headers: { cookie } });
  assert.equal(downstream.cookies.get(sessionCookie)?.value, refreshedCookie);
  assert.ok(!downstream.cookies.get(`${sessionCookie}.0`)?.value);
  assert.ok(!downstream.cookies.get(`${sessionCookie}.1`)?.value);
  assert.equal(downstream.cookies.get('portal-preference')?.value, 'compact');
}

test('canonical portal home rewrites with rotated cookies on the current request and browser response', async () => {
  const { middleware, authCalls } = loadMiddleware();
  const response = await middleware(request('/home?tab=reports'));

  assert.deepEqual(authCalls, ['/auth/v1/token', '/auth/v1/user']);
  assert.equal(response.headers.get('x-middleware-rewrite'), `https://${portalHost}/portal/home?tab=reports`);
  assert.match(response.headers.get('cache-control'), /\bno-store\b/);
  assertSameRequestRefresh(response, assertRefreshedBrowserCookies(response));
});

test('root URL preserves rotated browser cookies when redirecting to canonical portal home', async () => {
  const { middleware, authCalls } = loadMiddleware();
  const response = await middleware(request('/'));

  assert.deepEqual(authCalls, ['/auth/v1/token', '/auth/v1/user']);
  assert.equal(response.status, 307);
  assert.equal(response.headers.get('location'), `https://${portalHost}/home`);
  assertRefreshedBrowserCookies(response);
});

test('a rejected refresh clears stale browser cookies when redirecting to login', async () => {
  const { middleware, authCalls } = loadMiddleware({ denyRefresh: true });
  const response = await middleware(request('/home?tab=reports'));

  assert.deepEqual(authCalls, ['/auth/v1/token']);
  assert.equal(response.status, 307);
  const destination = new URL(response.headers.get('location'));
  assert.equal(destination.pathname, '/login');
  assert.equal(destination.searchParams.get('redirect'), '/home?tab=reports');
  assertBrowserCookieCleanup(response);
});

test('signed-out password setup POST reaches the token validator without checking the browser session', async () => {
  const fixture = loadMiddleware();
  const path = '/api/portal/auth/set-password';
  const input = {
    email: 'pilot@example.com',
    password: 'fixture-password',
    confirmPassword: 'fixture-password',
    token: 'invalid-fixture-token',
  };
  const checkedTokens = [];
  const { POST } = load('app/api/portal/auth/set-password/route.ts', {
    'next/server': { NextRequest, NextResponse },
    '@/lib/portal/provisioning': {
      async setPortalUserPassword(email, password, token) {
        assert.equal(email, input.email);
        assert.equal(password, input.password);
        checkedTokens.push(token);
        throw new Error('Invalid fixture setup token.');
      },
    },
  });

  for (const host of [portalHost, 'ecofocusresearch.com']) {
    for (const cookie of ['', staleCookies.join('; ')]) {
      const req = new NextRequest(`https://${host}${path}`, {
        method: 'POST',
        headers: { host, cookie, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
      const response = await fixture.middleware(req);
      assert.equal(response.headers.get('x-middleware-next'), '1', host);
      assert.equal(response.headers.get('location'), null);
      assert.match(response.headers.get('cache-control'), /\bno-store\b/);

      const handlerResponse = await POST(req);
      assert.equal(handlerResponse.status, 400);
      assert.deepEqual(await handlerResponse.json(), { error: 'Invalid fixture setup token.' });
    }
  }

  assert.deepEqual(checkedTokens, Array(4).fill(input.token));
  assert.equal(fixture.authClientsCreated, 0);
  assert.deepEqual(fixture.authCalls, []);
});

test('signed-out requests on other methods and neighboring paths still require a session', async () => {
  const { middleware } = loadMiddleware();
  const path = '/api/portal/auth/set-password';
  const requests = [
    { method: 'GET', path },
    { method: 'PATCH', path },
    { method: 'POST', path: `${path}/other` },
    { method: 'POST', path: `${path}-other` },
    { method: 'POST', path: '/api/portal/team/invites/fixture-invite/resend' },
  ];

  for (const host of [portalHost, 'ecofocusresearch.com']) {
    for (const { method, path: requestPath } of requests) {
      const req = new NextRequest(`https://${host}${requestPath}`, { method, headers: { host } });
      const response = await middleware(req);
      assert.equal(response.status, 307, `${host} ${method} ${requestPath}`);
      const destination = new URL(response.headers.get('location'));
      assert.equal(destination.pathname, host === portalHost ? '/login' : '/portal/login');
      assert.equal(destination.searchParams.get('redirect'), requestPath);
    }
  }
});
