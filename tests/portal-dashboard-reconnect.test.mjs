import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from '../services/displayr-gateway/node_modules/playwright/index.mjs';

test('dashboard reconnect waits for the new viewer before another launch', async () => {
  const bundle = await build({
    stdin: {
      contents: `
        import { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { DisplayrEmbedFrame } from './components/portal/DisplayrEmbedFrame';

        const dashboard = { id: 'report', slug: 'report', name: 'Dashboard viewer' };
        window.refreshCount = 0;

        function Fixture() {
          const [src, setSrc] = useState('/viewer/0');
          window.refreshDashboard = () => {
            window.refreshCount += 1;
            setSrc('/viewer/' + window.refreshCount);
          };
          return <DisplayrEmbedFrame dashboard={dashboard} iframeSrc={src} isConfigured />;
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
    plugins: [{
      name: 'dashboard-fixture',
      setup(builder) {
        builder.onResolve({ filter: /^next\/(image|navigation)$/ }, ({ path }) => ({ path, namespace: 'fixture' }));
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({
          contents: path === 'next/navigation'
            ? 'export const useRouter = () => ({ refresh: () => window.refreshDashboard() });'
            : 'export default function Image() { return null; }',
        }));
      },
    }],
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
  let releaseFirstReconnect;
  const firstResponse = new Promise((resolve) => { releaseFirstReconnect = resolve; });
  try {
    browser = await chromium.launch({ executablePath: process.env.TEST_CHROME_PATH, args: ['--no-sandbox'] });
    const page = await browser.newPage();
    const launches = [];
    await page.route('**/viewer/*', async (route) => {
      const path = new URL(route.request().url()).pathname;
      launches.push(path);
      if (path === '/viewer/1') await firstResponse;
      await route.fulfill({ contentType: 'text/html', body: '<p>Dashboard loaded</p>' });
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);

    const viewer = page.frameLocator('iframe[title="Dashboard viewer"]');
    const reconnect = page.getByRole('button', { name: /^Reconnect( dashboard|ing…)$/ });
    const enabledReconnect = reconnect.and(page.locator('button:enabled'));
    await viewer.getByText('Dashboard loaded').waitFor();
    await Promise.all([
      page.waitForRequest((request) => new URL(request.url()).pathname === '/viewer/1'),
      enabledReconnect.evaluate((button) => {
        button.click();
        button.click();
      }),
    ]);

    // The new iframe has started loading, so the router refresh has already committed.
    assert.equal(await reconnect.isDisabled(), true);
    await page.getByRole('button', { name: 'Open large view' }).click();
    assert.equal(await reconnect.isDisabled(), true);
    await reconnect.evaluate((button) => { button.click(); });
    assert.equal(await page.evaluate(() => window.refreshCount), 1);
    assert.deepEqual(launches, ['/viewer/0', '/viewer/1']);

    releaseFirstReconnect();
    await viewer.getByText('Dashboard loaded').waitFor();
    await Promise.all([
      page.waitForRequest((request) => new URL(request.url()).pathname === '/viewer/2'),
      enabledReconnect.click(),
    ]);
    await viewer.getByText('Dashboard loaded').waitFor();
    assert.equal(await page.evaluate(() => window.refreshCount), 2);
    assert.deepEqual(launches, ['/viewer/0', '/viewer/1', '/viewer/2']);
  } finally {
    releaseFirstReconnect();
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
