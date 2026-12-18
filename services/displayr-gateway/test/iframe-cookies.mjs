// Opt-in real Chromium regression; requires openssl, no live credentials.
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { createGateway } from '../../../experiments/displayr-gateway/gateway.mjs';
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const close = server => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
const dir = await mkdtemp(join(tmpdir(), 'ecofocus-cookie-test-'));
let browser, gateway, ingress, upstream;
let clock = Date.now();
let renewalRequests = 0;
let denyRenewal = false;
let dashboardFailureStatus = 0;
const client = await build({
  stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
    import {DisplayrSessionRenewal} from './components/portal/DisplayrSessionRenewal';
    createRoot(document.getElementById('renewal-root')).render(React.createElement(DisplayrSessionRenewal, {origin: window.gatewayOrigin, dashboardSlug: 'report', ready: true}));`,
    resolveDir: new URL('../../../', import.meta.url).pathname, loader: 'tsx' },
  bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
});
try {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'), '-days', '1', '-subj', '/CN=gateway.test'], { stdio: 'ignore' });
  const exportBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0x80]);
  upstream = http.createServer((req, res) => {
    if (dashboardFailureStatus && req.url.startsWith('/Dashboard?')) {
      res.writeHead(dashboardFailureStatus, { 'Content-Type': 'text/html', 'Content-Security-Policy': "frame-ancestors 'none'" });
      res.end('<p>Private upstream failure details</p>');
      return;
    }
    if (req.url === '/viewer-401') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end('{"error":"Viewer session expired"}');
      return;
    }
    if (req.url === '/viewer.js') {
      res.setHeader('Content-Type', 'text/javascript');
      // Preserve the observed Displayr handler shape so the browser exercises
      // the real gateway rewrite, including a programmatic download click.
      res.end(`// /Dashboard/DownloadExport/{0}/{1}
        document.querySelector('button').onclick=()=>{let a='/Dashboard/DownloadExport/101/test/result.xlsx',c='result.xlsx',p=document.createElement('a');p.style.display='none',p.href=a,p.download=c,document.body.appendChild(p),p.onclick=l=>l.stopPropagation(),p.click()}`);
      return;
    }
    if (req.url.startsWith('/Dashboard/DownloadExport/')) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="result.xlsx"' });
      res.end(exportBytes);
      return;
    }
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Content-Security-Policy', "script-src 'nonce-viewerNonce' 'strict-dynamic'");
    res.end(`<html><head><style>
      #top { position: absolute; top: 0; right: 0; width: 20px; height: 50px; }
      #root-panels-group { position: absolute; top: 50px; right: 0; bottom: 0; width: 20px; }
      #report-tree { position: absolute; top: 0; bottom: 0; }
      @media (min-width: 400px) { #top { height: 64px; } }
    </style></head><body class="dashboard view">
      <h1>Private pilot report</h1><button>Export Excel</button>
      <div id="top"></div><div id="root-panels-group"><div id="report-tree">Home</div></div>
      <script nonce="viewerNonce" src="/viewer.js"></script>
    </body></html>`);
  });
  const upstreamPort = await listen(upstream);
  ingress = https.createServer({ key: await readFile(join(dir, 'key.pem')), cert: await readFile(join(dir, 'cert.pem')) }, (req, res) => {
    const url = new URL(req.url, `https://${req.headers.host}`);
    if (url.hostname === 'gateway.test') gateway.server.emit('request', req, res);
    else {
      if (url.pathname === '/client.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(client.outputFiles[0].text); return; }
      if (url.pathname === '/api/portal/displayr/renew' && req.method === 'POST') {
        renewalRequests++;
        res.writeHead(denyRenewal ? 403 : 200, { 'Content-Type': 'application/json' });
        const ticket = denyRenewal ? null : gateway.issueLaunch({ userId: 'test-viewer', dashboardId: '101', renewal: true });
        res.end(JSON.stringify(ticket ? { renewalUrl: `https://gateway.test:${port}/__gateway/renew?ticket=${ticket}` } : { error: 'Denied' }));
        return;
      }
      const src = url.searchParams.get('launch') || `https://gateway.test:${port}/Dashboard?project_id=101`;
      res.setHeader('Content-Type', 'text/html');
      res.end(`<iframe src="${src}"></iframe>${url.searchParams.has('client') ? `<div id="renewal-root"></div><script>window.gatewayOrigin="https://gateway.test:${port}"</script><script src="/client.js"></script>` : ''}`);
    }
  });
  const port = await listen(ingress);
  const portalOrigin = `https://portal.test:${port}`;
  const gatewayOrigin = `https://gateway.test:${port}`;
  gateway = createGateway({ upstreamOrigin: `http://127.0.0.1:${upstreamPort}`, gatewayOrigin, portalOrigin, now: () => clock, authorize: async () => true, resolveDashboard: () => '/Dashboard?project_id=101' });
  browser = await chromium.launch({ headless: true, args: ['--no-proxy-server', '--host-resolver-rules=MAP portal.test 127.0.0.1, MAP gateway.test 127.0.0.1, MAP other.test 127.0.0.1'], ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}) });
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.activitySignals = [];
    window.connectionSignals = [];
    window.addEventListener('message', (event) => {
      if (event.data?.type === 'ecofocus-dashboard-activity') {
        window.activitySignals.push({
          origin: event.origin, viewerSource: event.source === document.querySelector('iframe')?.contentWindow, data: event.data,
        });
      }
      if (event.data?.type === 'ecofocus-dashboard-connection-lost') {
        window.connectionSignals.push({
          origin: event.origin, viewerSource: event.source === document.querySelector('iframe')?.contentWindow, data: event.data,
        });
      }
    });
  });
  async function expectInitialConnectionLoss(launchTicket, source, reason) {
    const launch = gatewayOrigin + '/__gateway/launch?ticket=' + launchTicket;
    await page.goto(portalOrigin + '/?launch=' + encodeURIComponent(launch));
    await page.waitForFunction(() => window.connectionSignals.length === 1);
    assert.deepEqual(await page.evaluate(() => window.connectionSignals), [{
      origin: gatewayOrigin, viewerSource: true, data: { type: 'ecofocus-dashboard-connection-lost', source, ...(reason ? { reason } : {}) },
    }]);
    await page.frameLocator('iframe').getByText('The dashboard could not connect.', { exact: false }).waitFor();
  }
  await expectInitialConnectionLoss('invalid-launch-ticket', 'gateway');
  dashboardFailureStatus = 503;
  await expectInitialConnectionLoss(gateway.issueLaunch({ userId: 'test-viewer', dashboardId: '101' }), 'displayr');
  dashboardFailureStatus = 401;
  await expectInitialConnectionLoss(gateway.issueLaunch({ userId: 'test-viewer', dashboardId: '101' }), 'displayr', 'UPSTREAM_UNAUTHORIZED');
  dashboardFailureStatus = 0;
  const ticket = gateway.issueLaunch({ userId: 'test-viewer', dashboardId: '101' });
  await page.goto(portalOrigin + '/?launch=' + encodeURIComponent(gatewayOrigin + '/__gateway/launch?ticket=' + ticket));
  const report = page.frameLocator('iframe').getByRole('heading', { name: 'Private pilot report' });
  await report.dispatchEvent('pointerdown');
  assert.equal(await page.evaluate(() => new Promise((resolve) => setTimeout(() => resolve(window.activitySignals.length), 100))), 0);
  await report.click();
  await page.waitForFunction(() => window.activitySignals.length > 0);
  assert.deepEqual(await page.evaluate(() => window.activitySignals), [{
    origin: gatewayOrigin, viewerSource: true, data: { type: 'ecofocus-dashboard-activity' },
  }]);
  const viewer = page.frameLocator('iframe');
  const tree = viewer.locator('#report-tree');
  const geometry = () => tree.evaluate(node => ({
    toolbarBottom: document.getElementById('top').getBoundingClientRect().bottom,
    treeTop: node.getBoundingClientRect().top,
    treeBottom: node.getBoundingClientRect().bottom,
  }));
  const inlineGeometry = await geometry();
  assert.equal(inlineGeometry.treeTop, inlineGeometry.toolbarBottom);
  await tree.evaluate(node => { node.dataset.viewerState = 'preserved'; });
  await page.locator('iframe').evaluate(frame => { frame.width = 500; });
  // Keep the same dashboard document when Displayr's toolbar wraps differently.
  await viewer.locator('#report-tree[style*="top: 14px"]').waitFor();
  const expandedGeometry = await geometry();
  assert.equal(expandedGeometry.treeTop, expandedGeometry.toolbarBottom);
  assert.equal(expandedGeometry.treeBottom, inlineGeometry.treeBottom);
  assert.equal(await tree.getAttribute('data-viewer-state'), 'preserved');
  await page.locator('iframe').evaluate(frame => { frame.removeAttribute('width'); });
  await viewer.locator('#report-tree:not([style*="top:"])').waitFor();
  assert.deepEqual(await geometry(), inlineGeometry);

  const cookie = (await context.cookies()).find(value => value.name === 'ef_gateway_session');
  assert.ok(cookie);
  assert.equal(cookie.httpOnly, true);
  assert.equal(cookie.secure, true);
  assert.equal(cookie.sameSite, 'None');
  assert.ok(cookie.partitionKey);
  await page.goto(portalOrigin);
  await page.frameLocator('iframe').getByRole('heading', { name: 'Private pilot report' }).waitFor();
  // Advance past the original lease lifetime through two renewals. The report
  // DOM must survive while a separate iframe refreshes the partitioned cookie.
  await page.frameLocator('iframe').getByRole('heading').evaluate(el => el.dataset.unsaved = 'retained');
  for (let i = 0; i < 2; i++) {
    clock += 8 * 60_000;
    const renewal = gateway.issueLaunch({ userId: 'test-viewer', dashboardId: '101', renewal: true });
    await page.evaluate(({ origin, ticket }) => new Promise((resolve, reject) => {
      const hidden = document.createElement('iframe');
      hidden.hidden = true;
      const timeout = setTimeout(() => reject(new Error('Renewal acknowledgment missing')), 5000);
      const listener = event => {
        if (event.origin === origin && event.source === hidden.contentWindow && event.data?.type === 'ecofocus-dashboard-renewed') {
          clearTimeout(timeout); window.removeEventListener('message', listener); hidden.remove(); resolve(true);
        }
      };
      window.addEventListener('message', listener);
      hidden.src = origin + '/__gateway/renew?ticket=' + ticket;
      document.body.appendChild(hidden);
    }), { origin: gatewayOrigin, ticket: renewal });
  }
  assert.equal(await page.frameLocator('iframe').getByRole('heading').getAttribute('data-unsaved'), 'retained');
  const downloadEvent = page.waitForEvent('download');
  await page.frameLocator('iframe').getByRole('button', { name: 'Export Excel' }).click();
  const download = await downloadEvent;
  assert.equal(await download.failure(), null);
  assert.equal(download.suggestedFilename(), 'result.xlsx');
  assert.deepEqual(await readFile(await download.path()), exportBytes);
  await page.frameLocator('iframe').getByRole('heading', { name: 'Private pilot report' }).waitFor();
  await page.addInitScript(() => { window.renewalAcks = 0; window.addEventListener('message', event => { if (event.data?.type === 'ecofocus-dashboard-renewed') window.renewalAcks++; }); });
  await page.clock.install();
  await page.goto(portalOrigin + '/?client=1');
  await page.clock.runFor(1500);
  await page.waitForFunction(() => !!document.querySelector('iframe[title="Dashboard session renewal"]')?.src.includes('/__gateway/renew'));
  await page.waitForFunction(() => window.renewalAcks === 1);
  assert.equal(renewalRequests, 1);
  await page.clock.runFor(1000);
  clock += 3 * 60_000;
  await page.clock.fastForward(3 * 60_000);
  await page.waitForFunction(() => document.querySelector('iframe[title="Dashboard session renewal"]')?.src.includes('/__gateway/renew'));
  // Network is real; wait until the second POST has reached the fixture.
  for (let i = 0; renewalRequests < 2 && i < 50; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(renewalRequests, 2);
  await page.waitForFunction(() => window.renewalAcks === 2);
  denyRenewal = true;
  await page.clock.runFor(1000);
  await page.clock.fastForward(3 * 60_000);
  await page.getByRole('status').waitFor();
  assert.match(await page.getByRole('status').innerText(), /Dashboard access renewal was interrupted/);
  assert.equal(await page.frameLocator('iframe').first().getByRole('heading').innerText(), 'Private pilot report');
  const anonymous = await context.newPage();
  assert.equal((await anonymous.goto(gatewayOrigin + '/Dashboard/DownloadExport/101/test/result.xlsx')).status(), 401);
  await anonymous.close();
  const denied = page.waitForResponse(r => r.url().startsWith(gatewayOrigin + '/Dashboard'));
  await page.goto(`https://other.test:${port}`);
  assert.equal((await denied).status(), 401);
  assert.deepEqual(await page.evaluate(() => window.connectionSignals), []);

  for (const source of ['displayr', 'gateway']) {
    const ticket = gateway.issueLaunch({ userId: 'test-viewer', dashboardId: '101' });
    await page.goto(portalOrigin + '/?launch=' + encodeURIComponent(gatewayOrigin + '/__gateway/launch?ticket=' + ticket));
    if (source === 'gateway') clock += 15 * 60_000;
    const statuses = await page.frameLocator('iframe').getByRole('heading', { name: 'Private pilot report' }).evaluate(async () => {
      const fetchStatus = fetch('/viewer-401').then(response => response.status);
      const xhrStatus = new Promise(resolve => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', '/viewer-401');
        xhr.onload = () => resolve(xhr.status);
        xhr.send();
      });
      return Promise.all([fetchStatus, xhrStatus]);
    });
    assert.deepEqual(statuses, [401, 401]);
    await page.waitForFunction(() => window.connectionSignals.length > 0);
    assert.deepEqual(await page.evaluate(() => window.connectionSignals), [{
      origin: gatewayOrigin, viewerSource: true, data: {
        type: 'ecofocus-dashboard-connection-lost', source,
        ...(source === 'displayr' ? { reason: 'UPSTREAM_UNAUTHORIZED' } : {}),
      },
    }]);
  }
  console.log('PASS: trusted iframe input, launch, reload, renewal beyond 15 minutes, exact-byte export and distinct 401 signals work. Anonymous exports and other embedding sites remain denied.');
} finally {
  await browser?.close();
  await gateway?.close();
  if (ingress) await close(ingress);
  if (upstream) await close(upstream);
  await rm(dir, { recursive: true, force: true });
}
