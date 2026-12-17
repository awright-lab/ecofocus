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
        navigator.sendBeacon = (path, body) => {
          sends.push(body.text().then((text) => ({ path, ...JSON.parse(text) })));
          return true;
        };
        window.usageRequests = () => Promise.all(sends);

        function Fixture() {
          const viewerFrame = useRef(null);
          const { timedOut } = useDashboardUsageTracking({
            dashboardId: 'report',
            workspaceCompanyId: 'workspace',
            dashboardSessionId: '00000000-0000-4000-8000-000000000001',
            enabled: true,
            viewerFrame,
            viewerOrigin: null,
          });
          return <p>{timedOut ? 'Timed out' : 'Active'}</p>;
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
    const checkpoints = Array.from({ length: 11 }, (_, index) => [(index + 1) * 80_000]);
    const cases = [
      { steps: [...checkpoints, [900_000]], overdueMs: 0 },
      { steps: [[1_140_000], [1_200_000]], overdueMs: 240_000 },
      { steps: [[30_000, true], [45_000, true], [900_000]], overdueMs: 0, expectedCharges: [1, 14] },
    ];

    for (const { steps, overdueMs, expectedCharges } of cases) {
      const page = await browser.newPage();
      try {
        await page.goto(`http://127.0.0.1:${server.address().port}`);
        await page.waitForFunction(() => typeof window.advanceUsageClock === 'function');

        const requests = await page.evaluate((sequence) => {
          for (const [ms, hide] of sequence) window.advanceUsageClock(ms, hide);
          return window.usageRequests();
        }, steps);
        await page.getByText('Timed out', { exact: true }).waitFor();

        const charges = requests.filter((request) => request.path === '/api/portal/usage').map((request) => request.minutesTracked);
        assert.equal(charges.reduce((total, minutes) => total + minutes, 0), 15);
        if (expectedCharges) assert.deepEqual(charges, expectedCharges);
        assert.deepEqual(requests.filter((request) => request.path === '/api/portal/usage/timeout').map((request) => request.overdueMs), [overdueMs]);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
