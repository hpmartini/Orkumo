/* global document -- read inside page.evaluate, in the renderer */
// The native browser view sits exactly on its pane after a window reload (A-21, AC-3), also when the
// renderer is slow, with a split and while another mode covers the pane. Measures the real bounds in
// main, so it needs an unpackaged Electron. The page comes from a Vite server, or from the app's own
// server (http://localhost:<port>) with DEVORBIT_WEB_DIST=<vite build>.
// Usage: APP_DIR=<repo> VITE_DEV_SERVER_URL=<url> NODE_PATH=<dir with playwright> \
//          node scripts/review/browser-view-reload-e2e.cjs <electron binary> <outDir> <home> <port>
const { _electron } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const [bin, out, home, port] = process.argv.slice(2);
const { APP_DIR, VITE_DEV_SERVER_URL } = process.env;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (id, ok, detail) => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: ${JSON.stringify(detail)}`);
};

fs.mkdirSync(out, { recursive: true });
fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
const stub = path.join(home, 'claude');
fs.writeFileSync(
  stub,
  '#!/usr/bin/env bash\ncase "$1" in agents) echo "[]" ;; --version) echo "2.1.347 (Claude Code)" ;; esac\n',
  { mode: 0o755 }
);
const site = http
  .createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<title>Page</title><body style="background:#f0f"><h1>Page</h1>');
  })
  .listen(Number(port) + 2, '127.0.0.1');

(async () => {
  let app;
  try {
    const env = {
      ...process.env,
      HOME: home,
      CFFIXED_USER_HOME: home,
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
      CLAUDE_CLI_PATH: stub,
      SERVER_PORT: port,
      ORKUMO_USER_DATA_DIR: path.join(home, 'userdata'),
      DEVHUB_PREMIUM_DIR: path.join(home, 'none'),
      ORKUMO_DISABLE_UPDATES: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({ executablePath: bin, args: [APP_DIR], env });
    let page = null;
    for (let i = 0; i < 120 && !page; i++) {
      page = app.windows().find((w) => w.url().startsWith(VITE_DEV_SERVER_URL)) ?? null;
      if (!page) await wait(500);
    }
    const modes = page.getByRole('group', { name: 'Mode' });
    await modes.waitFor({ timeout: 90_000 });
    await wait(4000);

    const go = (label) => modes.getByRole('button', { name: label, exact: true }).click();
    const native = () =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .flatMap((w) =>
            w.contentView.children.filter((v) => v.webContents && v.webContents !== w.webContents)
          )
          .map((v) => v.getBounds())
          .filter((b) => b.width > 0 && b.height > 0)
          .map((b) => [b.x, b.y, b.width, b.height])
      );
    const nativePictures = () =>
      app.evaluate(({ BrowserWindow }) =>
        Promise.all(
          BrowserWindow.getAllWindows()
            .flatMap((w) =>
              w.contentView.children.filter((v) => v.webContents && v.webContents !== w.webContents)
            )
            .map((v) => ({ v, b: v.getBounds() }))
            .filter(({ b }) => b.width > 0 && b.height > 0)
            .map(async ({ v, b }) => ({
              bounds: [b.x, b.y, b.width, b.height],
              src: (await v.webContents.capturePage()).toDataURL(),
            }))
        )
      );
    // The pane's surface below its address bar: the place the view belongs to
    const surfaces = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('div.flex-1.bg-white.relative')]
          .map((el) => el.getBoundingClientRect())
          .filter((r) => r.width > 0 && r.height > 0)
          .map((r) => [r.x, r.y, r.width, r.height].map(Math.round))
      );
    const measure = async (label, panes) => {
      const [got, want] = [await native(), await surfaces()];
      const ok = want.length === panes && JSON.stringify(got) === JSON.stringify(want);
      check(label, ok, { view: got, pane: want });
      // a page screenshot lacks native views: paint the view's own picture where main placed it
      const pictures = await nativePictures();
      await page.evaluate((views) => {
        for (const { bounds, src } of views) {
          const img = Object.assign(document.createElement('img'), {
            src,
            className: 'native-view-picture',
          });
          const [left, top, width, height] = bounds.map((n) => `${n}px`);
          Object.assign(img.style, { position: 'fixed', zIndex: 99999, left, top, width, height });
          document.body.append(img);
        }
      }, pictures);
      await page.screenshot({ path: path.join(out, `${label.replace(/\W+/g, '-')}.png`) });
      await page.evaluate(() =>
        document.querySelectorAll('.native-view-picture').forEach((img) => img.remove())
      );
    };
    const reload = async (label, panes) => {
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].webContents.reload()
      );
      await modes.waitFor({ timeout: 60_000 });
      await wait(5000);
      await measure(label, panes);
    };

    await page.keyboard.press('Meta+t');
    await wait(1200);
    await page.keyboard.type(`127.0.0.1:${Number(port) + 2}/a`);
    await page.keyboard.press('Enter');
    await wait(2500);
    await measure('open', 1);

    const cdp = await page.context().newCDPSession(page);
    for (const rate of [1, 4, 10]) {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate });
      await go('Agents');
      await wait(1500);
      for (let i = 1; i <= 3; i++) await reload(`reload cpu${rate} ${i}`, 1);
      await go('Board');
      await wait(1500);
      await measure(`board cpu${rate}`, 0);
      await reload(`board reload cpu${rate}`, 0);
    }
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await go('Agents');
    await wait(1500);
    const full = (await surfaces())[0];
    await page.keyboard.press('Meta+d');
    await page
      .getByRole('combobox', { name: 'Search agents, sessions and views' })
      .fill('Dashboard');
    await page
      .locator('[data-pane-id^="empty:"]')
      .getByRole('option', { name: 'Dashboard', exact: true })
      .click();
    await wait(1500);
    const half = (await surfaces())[0];
    check('split halves the pane', half[2] * half[3] < full[2] * full[3] * 0.7, { full, half });
    for (let i = 1; i <= 3; i++) await reload(`split reload ${i}`, 1);
  } catch (err) {
    check('run', false, String(err).slice(0, 400));
  } finally {
    await app?.close().catch(() => {});
    site.close();
  }
  process.exit(failed ? 1 : 0);
})();
