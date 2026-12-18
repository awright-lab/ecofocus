import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from '../services/displayr-gateway/node_modules/playwright/index.mjs';

test('dashboard usage keeps partial minutes between checkpoints and stops at the idle cutoff', async () => {
  const bundle = await build({
    stdin: {
      contents: `
        import { useRef } from 'react';
        import { createRoot } from 'react-dom/client';
        import { useDashboardUsageTracking } from './components/portal/useDashboardUsageTracking';

        let elapsed = 0;
        Date.now = () => elapsed;
        window.setInterval = (checkpoint) => {
          window.advanceUsageClock = (ms, hide) => {
            elapsed = ms;
            if (hide) window.dispatchEvent(new Event('pagehide'));
            else checkpoint();
          };
          return 1_000_001;
        };

        const sends = [];
        const isDemo = location.search === '?demo';
        navigator.sendBeacon = (path, body) => {
          sends.push(body.text().then((text) => ({ path, ...JSON.parse(text) })));
          return true;
        };
        if (isDemo) window.fetch = async (path, options) => {
          sends.push(Promise.resolve({ path, ...JSON.parse(options.body) }));
          if (sends.length === 1) throw new Error('Temporary connection loss');
          return new Response('{"usageExhausted":true}', { status: 200 });
        };
        window.usageRequests = () => Promise.all(sends);

        function Fixture() {
          const viewerFrame = useRef(null);
          const { idleWarning, timedOut, allowanceExhausted, keepWorking } = useDashboardUsageTracking({
            dashboardId: 'report',
            workspaceCompanyId: 'workspace',
            dashboardSessionId: '00000000-0000-4000-8000-000000000001',
            usagePool: isDemo ? 'demo' : 'licensed',
            enabled: true,
            viewerFrame,
            viewerOrigin: null,
          });
          return (
            <>
              <p>{allowanceExhausted ? 'Demo hours exhausted' : timedOut ? 'Timed out' : idleWarning ? 'Idle warning' : 'Active'}</p>
              <button onClick={keepWorking}>Keep working</button>
            </>
          );
        }

        createRoot(document.getElementById('app')).render(<Fixture />);
      `,
      loader: 'tsx',
      resolveDir: process.cwd(),
    },
    bundle: true,
    jsx: 'automatic',
    platform: 'browser',
    write: false,
  });

  const server = createServer((request, response) => {
    if (request.url === '/fixture.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(bundle.outputFiles[0].contents);
    } else {
      response.writeHead(200, { 'Content-Type': 'text/html' }).end('<div id="app"></div><script src="/fixture.js"></script>');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.TEST_CHROME_PATH, args: ['--no-sandbox'] });
    const cases = [
      { steps: [[80_000], [160_000], [240_000], [300_000]], overdueMs: 0, expectedCharges: [1, 1, 2, 1] },
      { steps: [[540_000], [600_000]], overdueMs: 240_000, expectedCharges: [5] },
      { steps: [[30_000, true], [45_000, true], [300_000]], overdueMs: 0, expectedCharges: [1, 4] },
    ];

    async function withClockPage(check, query = '') {
      const page = await browser.newPage();
      try {
        await page.goto(`http://127.0.0.1:${server.address().port}/${query}`);
        await page.waitForFunction(() => typeof window.advanceUsageClock === 'function');
        await check(page);
      } finally {
        await page.close();
      }
    }

    for (const { steps, overdueMs, expectedCharges } of cases) {
      await withClockPage(async (page) => {
        const requests = await page.evaluate((sequence) => {
          for (const [ms, hide] of sequence) window.advanceUsageClock(ms, hide);
          return window.usageRequests();
        }, steps);
        await page.getByText('Timed out', { exact: true }).waitFor();

        const charges = requests.filter((request) => request.path === '/api/portal/usage').map((request) => request.minutesTracked);
        assert.deepEqual(charges, expectedCharges);
        assert.deepEqual(requests.filter((request) => request.path === '/api/portal/usage/timeout').map((request) => request.overdueMs), [overdueMs]);
      });
    }

    await withClockPage(async (page) => {
      const advance = (ms) => page.evaluate((time) => window.advanceUsageClock(time), ms);

      await advance(179_999);
      await page.getByText('Active', { exact: true }).waitFor();
      await advance(180_000);
      await page.getByText('Idle warning', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Keep working' }).click();

      await advance(300_000);
      await page.getByText('Active', { exact: true }).waitFor();
      await advance(360_000);
      await page.getByText('Idle warning', { exact: true }).waitFor();
      await advance(480_000);
      await page.getByText('Timed out', { exact: true }).waitFor();

      const requests = await page.evaluate(() => window.usageRequests());
      const charges = requests.filter((request) => request.path === '/api/portal/usage');
      assert.equal(charges.reduce((total, request) => total + request.minutesTracked, 0), 8);
      assert.deepEqual(requests.filter((request) => request.path === '/api/portal/usage/timeout').map((request) => request.overdueMs), [0]);
    });

    await withClockPage(async (page) => {
      await page.evaluate(() => window.advanceUsageClock(60_000));
      await page.evaluate(() => window.advanceUsageClock(120_000));
      await page.getByText('Demo hours exhausted', { exact: true }).waitFor();
      await page.evaluate(() => window.advanceUsageClock(300_000));
      const requests = await page.evaluate(() => window.usageRequests());
      assert.deepEqual(requests.map(({ path, minutesTracked }) => [path, minutesTracked]), [
        ['/api/portal/usage', 1], ['/api/portal/usage', 2],
      ]);
    }, '?demo');
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
