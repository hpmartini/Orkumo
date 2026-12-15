/* global document, performance, innerWidth, innerHeight -- read inside page.evaluate, in the renderer */
// Every mode opens without a reload, Cockpit mounts, the console stays clean: against the packaged
// app. Its inspector is closed (fuses), so this drives the renderer over the DevTools port.
// Usage: NODE_PATH=<dir with playwright> node view-smoke-e2e.cjs <app binary> <outDir> <home> <port>
// <home>/modules may hold module folders (copied, never linked).
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const [bin, out, home, port] = process.argv.slice(2);
const cdp = Number(port) + 1;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (id, ok, detail) => {
  if (!ok) failed++;
  console.log(
    `${ok ? 'PASS' : 'FAIL'} ${id}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}`
  );
};

(async () => {
  fs.mkdirSync(out, { recursive: true });
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const stub = path.join(home, 'claude');
  fs.writeFileSync(
    stub,
    `#!/usr/bin/env bash\ncase "$1" in agents) echo '[]' ;; --version) echo "2.1.347 (Claude Code)" ;; *) exit 0 ;; esac\n`,
    { mode: 0o755 }
  );
  const env = {
    ...process.env,
    HOME: home,
    CFFIXED_USER_HOME: home,
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    CLAUDE_CLI_PATH: stub,
    SERVER_PORT: port,
    ORKUMO_USER_DATA_DIR: path.join(home, 'userdata'),
    DEVHUB_PREMIUM_DIR: path.join(home, 'modules'),
    ORKUMO_DISABLE_UPDATES: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const log = fs.openSync(path.join(out, 'app.log'), 'w');
  const child = spawn(bin, [`--remote-debugging-port=${cdp}`], {
    env,
    stdio: ['ignore', log, log],
  });
  const problems = [];
  try {
    let browser = null;
    for (let i = 0; i < 90 && !browser; i++) {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`).catch(() => null);
      if (!browser) await wait(1000);
    }
    if (!browser) throw new Error('app did not open its DevTools port');
    let page = null;
    for (let i = 0; i < 60 && !page; i++) {
      page =
        browser
          .contexts()
          .flatMap((c) => c.pages())
          .find((p) => !/^devtools|about:blank/.test(p.url())) ?? null;
      if (!page) await wait(1000);
    }
    page.on(
      'console',
      (m) => m.type() === 'error' && problems.push(`${m.text().slice(0, 200)} ${m.location().url}`)
    );
    page.on('pageerror', (e) => problems.push(`pageerror ${e.message}`));
    const modes = page.getByRole('group', { name: 'Mode' });
    await modes.waitFor({ timeout: 90_000 });
    await wait(4000);
    const loads = await page.evaluate(() => performance.timeOrigin);
    const labels = await modes
      .getByRole('button')
      .evaluateAll((b) => b.map((x) => x.getAttribute('aria-label')));
    console.log('modes', labels, page.url());
    const seen = new Set();
    for (const label of [...labels, ...labels.slice().reverse()]) {
      const b = modes.getByRole('button', { name: label, exact: true });
      const t = Date.now();
      if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click({ timeout: 5000 });
      const ok = await page
        .waitForFunction(
          (l) =>
            document
              .querySelector(`[aria-label="Mode"] [aria-label="${l}"]`)
              ?.getAttribute('aria-pressed') === 'true',
          label,
          { timeout: 5000 }
        )
        .then(
          () => true,
          () => false
        );
      await wait(700);
      // what the user sees: the text of the element in the middle of the window
      const view = await page.evaluate(() => {
        const el = document.elementFromPoint(innerWidth * 0.6, innerHeight * 0.5);
        return (
          (el?.closest('.absolute.inset-0') ?? el)?.innerText?.replace(/\s+/g, ' ').slice(0, 90) ??
          ''
        );
      });
      if (!seen.has(label))
        await page.screenshot({ path: path.join(out, `${label.replace(/\W+/g, '-')}.png`) });
      seen.add(label);
      check(`view ${label}`, ok, { ms: Date.now() - t, view });
      if (label === 'Cockpit') {
        const ui = page.locator('[data-module="cockpit"]').first();
        const text = (await ui.isVisible()) ? await ui.innerText() : '';
        check('cockpit content', text.trim().length > 40, text.trim().length);
      }
    }
    check('no reload', loads === (await page.evaluate(() => performance.timeOrigin)));
    check('console clean', problems.length === 0, problems.slice(0, 12));
  } catch (err) {
    check('run', false, String(err).slice(0, 400));
  } finally {
    child.kill('SIGTERM');
    await wait(3000);
  }
  process.exit(failed ? 1 : 0);
})();
