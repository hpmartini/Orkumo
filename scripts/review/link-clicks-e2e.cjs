/* global document, location, localStorage -- read inside page.evaluate, in the renderer */
// Links in a terminal pane and in the app's own pages open where the settings say (A-21, AC-6):
// Cmd+click and middle click in the system browser by default, another choice when set.
// Real Electron, real shell pane; only shell.openExternal is replaced, so no browser opens.
// Usage: APP_DIR=<repo> DEVORBIT_WEB_DIST=<vite build> NODE_PATH=<dir with playwright> \
//          node scripts/review/link-clicks-e2e.cjs <electron binary> <outDir> <home> <port>
const { _electron } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');

const [bin, out, home, port] = process.argv.slice(2);
const APP_URL = `http://localhost:${port}`;
const LINK = `http://127.0.0.1:${Number(port) + 2}/linked`;
const DEFAULT_KEYS = { cmd: 'system', shift: 'side', alt: 'builtin', middle: 'system' };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (id, ok, detail) => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: ${JSON.stringify(detail)}`);
};

fs.mkdirSync(out, { recursive: true });
fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
fs.writeFileSync(path.join(home, '.zshrc'), 'PS1="$ "\n');
const stub = path.join(home, 'claude');
fs.writeFileSync(
  stub,
  '#!/usr/bin/env bash\ncase "$1" in agents) echo "[]" ;; --version) echo "2.1.347 (Claude Code)" ;; esac\n',
  { mode: 0o755 }
);
const site = http
  .createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<title>Linked</title><h1>Linked</h1>');
  })
  .listen(Number(port) + 2, '127.0.0.1');

(async () => {
  let app;
  try {
    const env = {
      ...process.env,
      HOME: home,
      ZDOTDIR: home,
      CFFIXED_USER_HOME: home,
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
      CLAUDE_CLI_PATH: stub,
      SERVER_PORT: port,
      VITE_DEV_SERVER_URL: APP_URL,
      ORKUMO_USER_DATA_DIR: path.join(home, 'userdata'),
      DEVHUB_PREMIUM_DIR: path.join(home, 'none'),
      ORKUMO_DISABLE_UPDATES: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({ executablePath: bin, args: [process.env.APP_DIR], env });
    await app.evaluate(({ shell }) => {
      globalThis.__external = [];
      shell.openExternal = async (url) => void globalThis.__external.push(url);
    });
    let page = null;
    for (let i = 0; i < 120 && !page; i++) {
      page = app.windows().find((w) => w.url().startsWith(APP_URL)) ?? null;
      if (!page) await wait(500);
    }
    const modes = page.getByRole('group', { name: 'Mode' });
    await modes.waitFor({ timeout: 90_000 });

    const browserTabs = () =>
      page.evaluate(
        (link) => (localStorage.getItem('devOrbitAgentWorkspace.v2') ?? '').split(link).length - 1,
        LINK
      );
    // A fresh window with a new shell, so no browser tab or terminal mode is left from the last click
    let shells = 0;
    const openShell = async (settings) => {
      await page.evaluate(
        async ({ settings, id }) => {
          const res = await fetch('/api/settings/link-target', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(settings),
          });
          if (!res.ok) throw new Error(`settings: HTTP ${res.status}`);
          localStorage.setItem(
            'devOrbitAgentWorkspace.v2',
            JSON.stringify({ openIds: [id], activeId: id })
          );
          location.reload();
        },
        { settings, id: `shell:e2e${++shells}:${home}` }
      );
      await wait(1000);
      await modes.waitFor({ timeout: 60_000 });
      await modes.getByRole('button', { name: 'Agents', exact: true }).click();
      await page.locator('[data-agent-pane^="shell:"] .xterm-screen').waitFor({ timeout: 30_000 });
      await wait(2500);
      await app.evaluate(() => void (globalThis.__external.length = 0));
    };
    const outcome = async () => {
      await wait(1500);
      return {
        system: await app.evaluate(() => globalThis.__external.slice()),
        orkumo: await browserTabs(),
      };
    };
    const expectIn = async (label, where) => {
      const got = await outcome();
      const ok =
        where === 'system'
          ? got.system.length === 1 && got.system[0].startsWith(LINK) && got.orkumo === 0
          : where === 'orkumo'
            ? got.system.length === 0 && got.orkumo > 0
            : got.system.length === 0 && got.orkumo === 0;
      check(`${label} -> ${where}`, ok, got);
      await page.screenshot({ path: path.join(out, `${label.replace(/\W+/g, '-')}.png`) });
    };
    const clickLink = async (box, { button = 'left', modifier } = {}) => {
      await page.mouse.move(box.x, box.y);
      await wait(400);
      if (modifier) await page.keyboard.down(modifier);
      await page.mouse.move(box.x + 2, box.y);
      await wait(300);
      await page.mouse.click(box.x + 2, box.y, { button });
      if (modifier) await page.keyboard.up(modifier);
    };
    const terminal = async (label, where, click, { tracking = false, ...settings } = {}) => {
      await openShell({ linkTarget: 'builtin', linkKeys: DEFAULT_KEYS, ...settings });
      const screen = page.locator('[data-agent-pane^="shell:"] .xterm-screen');
      await screen.click({ position: { x: 300, y: 200 } });
      const mode = tracking ? '\\e[?1003h\\e[?1006h' : '';
      await page.keyboard.type(`clear; printf '${mode}${LINK}\\n'`);
      await page.keyboard.press('Enter');
      await wait(1000);
      const { x, y } = await screen.boundingBox();
      await clickLink({ x: x + 60, y: y + 8 }, click);
      await expectIn(`terminal ${label}`, where);
    };
    const anchor = async (label, where, click, settings = {}) => {
      await openShell({ linkTarget: 'builtin', linkKeys: DEFAULT_KEYS, ...settings });
      await page.evaluate((href) => {
        const a = Object.assign(document.createElement('a'), {
          href,
          target: '_blank',
          textContent: 'linked page',
        });
        a.style.cssText =
          'position:fixed;left:400px;top:300px;z-index:99999;background:#fff;color:#00f;padding:8px';
        document.body.append(a);
      }, LINK);
      await clickLink({ x: 420, y: 315 }, click);
      await expectIn(`page ${label}`, where);
    };

    const cmd = { modifier: 'Meta' };
    const middle = { button: 'middle' };
    await terminal('cmd', 'system', cmd);
    await terminal('middle', 'system', middle);
    await terminal('plain', 'nowhere', {});
    await terminal('cmd, program reads the mouse', 'system', cmd, { tracking: true });
    await terminal('middle, program reads the mouse', 'system', middle, { tracking: true });
    await terminal('cmd set to built-in', 'orkumo', cmd, {
      linkKeys: { ...DEFAULT_KEYS, cmd: 'builtin' },
    });
    await terminal('middle set to built-in', 'orkumo', middle, {
      linkKeys: { ...DEFAULT_KEYS, middle: 'builtin' },
    });
    await anchor('cmd', 'system', cmd);
    await anchor('middle', 'system', middle);
    await anchor('plain, built-in', 'orkumo', {});
    await anchor('plain, system', 'system', {}, { linkTarget: 'system' });
    await anchor('cmd set to built-in', 'orkumo', cmd, {
      linkTarget: 'system',
      linkKeys: { ...DEFAULT_KEYS, cmd: 'builtin' },
    });
  } catch (err) {
    check('run', false, String(err).slice(0, 400));
  } finally {
    await app?.close().catch(() => {});
    site.close();
  }
  process.exit(failed ? 1 : 0);
})();
