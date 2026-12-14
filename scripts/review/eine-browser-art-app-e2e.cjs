/* global document, localStorage, location -- read inside page.evaluate, in the renderer */
// One built-in browser (Vertrag 2026-12-14-orkumo-browser-btw-suche, I-06 AC-2), Electron app:
//   merge: a link from another mode (Shift+click = former "side view") opens a browser tab in the
//          agents workspace; the side panel is gone; a page the old panel had parked becomes a tab
//   back/forward: mouse side buttons (CDP native input), Cmd+[ / Cmd+] inside the page, toolbar
//   tabs + Cmd+W: Cmd+W typed inside the native page and in the address bar closes the current tab
// Usage: APP_DIR=<repo> VITE_DEV_SERVER_URL=<vite> NODE_PATH=<dir with playwright> \
//          node scripts/review/eine-browser-art-app-e2e.cjs <electron binary> <outDir> <home> <port> <pagesUrl>
const { _electron } = require('playwright');
const path = require('path');
const fs = require('fs');

const [bin, out, home, port, pages = 'http://127.0.0.1:3697'] = process.argv.slice(2);
const WS_KEY = 'devOrbitAgentWorkspace.v2';
const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id}${detail ? `: ${JSON.stringify(detail)}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(out, { recursive: true });

const settingsFile = path.join(
  home,
  'Library/Application Support/devorbit-dashboard/data/settings.json'
);
const cfg = path.join(home, '.claude');

function seed() {
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  fs.mkdirSync(cfg, { recursive: true });
  // A settings file of an older version: no split/browser actions, one removed action (#119)
  fs.writeFileSync(
    settingsFile,
    JSON.stringify({
      keyboardShortcuts: {
        goToDashboard: { key: 'h', description: 'Go to dashboard' },
        toggleSidebar: { key: 'b', modifiers: { meta: true }, description: 'Toggle sidebar' },
      },
    })
  );
  const stub = path.join(home, 'claude');
  fs.writeFileSync(
    stub,
    `#!/usr/bin/env bash\ncase "$1" in agents) echo '[]' ;; --version) echo "2.1.0 (Claude Code)" ;; *) exit 0 ;; esac\n`,
    { mode: 0o755 }
  );
  return stub;
}

async function launch(stub) {
  const env = {
    ...process.env,
    HOME: home,
    CFFIXED_USER_HOME: home,
    CLAUDE_CONFIG_DIR: cfg,
    CLAUDE_CLI_PATH: stub,
    SERVER_PORT: port,
    DEVHUB_PREMIUM_DIR: path.join(home, 'no-modules'),
    ORKUMO_DISABLE_UPDATES: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  // The packaged app closes the inspector (fuses, scripts/after-pack.cjs), which Playwright needs:
  // APP_DIR runs the same main process unpackaged (`electron <APP_DIR>`) against a Vite dev server
  const app = await _electron.launch({
    executablePath: bin,
    args: process.env.APP_DIR ? [process.env.APP_DIR] : [],
    env,
  });
  // unpackaged, main.js docks DevTools beside the page: find the page and close them
  let main = null;
  for (let i = 0; i < 120 && !main; i++) {
    main = app.windows().find((w) => /^https?:/.test(w.url())) ?? null;
    if (!main) await wait(500);
  }
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().forEach((w) => w.webContents.closeDevTools())
  );
  try {
    await main.getByRole('group', { name: 'Mode' }).waitFor({ timeout: 90_000 });
  } catch (err) {
    console.log(
      'windows:',
      app.windows().map((w) => w.url())
    );
    console.log((await main.evaluate(() => document.body.innerText)).slice(0, 1500));
    await main.screenshot({ path: path.join(out, 'app-launch-failed.png') });
    throw err;
  }
  await wait(1500);
  return { app, main };
}

const shot = async (app, name) => {
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.getBounds().height > 200);
    return (await w.capturePage()).toPNG().toString('base64');
  });
  fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(png, 'base64'));
  // the window capture leaves native views out (white): save each page as well
  const pages = await app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.getBounds().height > 200);
    const kids = (w.contentView?.children || []).filter(
      (k) => k.webContents && k.webContents !== w.webContents
    );
    return Promise.all(
      kids.map(async (k) => (await k.webContents.capturePage()).toPNG().toString('base64'))
    );
  });
  pages.forEach((b64, i) =>
    fs.writeFileSync(path.join(out, `${name}-view${i}.png`), Buffer.from(b64, 'base64'))
  );
};
const workspace = (main) =>
  main.evaluate((key) => JSON.parse(localStorage.getItem(key) || '{"tabs":[]}'), WS_KEY);
const activeTab = (ws) => ws.tabs.find((t) => t.id === ws.activeTabId);
/** URLs of the native views of the main window */
const views = (app) =>
  app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.getBounds().height > 200);
    return (w.contentView?.children || [])
      .filter((k) => k.webContents && k.webContents !== w.webContents)
      .map((k) => k.webContents.getURL());
  });
/** The browser toolbar's address field and Forward button, once the view reported its page */
const toolbarAt = async (main, suffix) => {
  const url = main.getByRole('textbox', { name: 'URL', exact: true }).first();
  const forward = main.getByRole('button', { name: 'Forward', exact: true }).first();
  for (let i = 0; i < 20; i++) {
    const field = await url.inputValue();
    if (field.endsWith(suffix)) return { field, forward: await forward.isEnabled() };
    await wait(200);
  }
  return { field: await url.inputValue(), forward: await forward.isEnabled() };
};
const viewAt = async (app, suffix) => {
  for (let i = 0; i < 30; i++) {
    if ((await views(app)).some((u) => u.endsWith(suffix))) return true;
    await wait(300);
  }
  return false;
};

/** The native view whose page ends with `suffix`, as an evaluate-able finder */
const viewDo = (app, suffix, fn) =>
  app.evaluate(
    async ({ BrowserWindow }, [s, body]) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.getBounds().height > 200);
      const wc = (w.contentView?.children || [])
        .filter((k) => k.webContents && k.webContents !== w.webContents)
        .map((k) => k.webContents)
        .find((c) => c.getURL().endsWith(s));
      if (!wc) return null;
      return new Function('wc', 'w', `return (async () => { ${body} })()`)(wc, w);
    },
    [suffix, fn]
  );
const focusWindow = (app) =>
  app.evaluate(({ app: electronApp, BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.getBounds().height > 200);
    electronApp.focus({ steal: true });
    w.focus();
    return w.isFocused();
  });
const urlBar = (main) => main.getByRole('textbox', { name: 'URL', exact: true }).first();

async function linkFromOtherMode(app, main) {
  // Dashboard mode, a link the app shows, Shift+click (the former "Side view" gesture)
  await main.evaluate(() => document.activeElement?.blur?.());
  await main.keyboard.press('h');
  await wait(800);
  const routeBefore = await main.evaluate(() => location.pathname + location.hash);
  await wait(800);
  await main.evaluate((href) => {
    const a = document.createElement('a');
    a.href = href;
    a.target = '_blank';
    a.textContent = 'external page';
    a.id = 'e2e-link';
    a.style.cssText =
      'position:fixed;left:200px;top:200px;z-index:99999;background:#fff;padding:8px';
    document.body.appendChild(a);
  }, `${pages}/a`);
  const before = (await workspace(main)).tabs.length;
  await main.click('#e2e-link', { modifiers: ['Shift'] });
  const loaded = await viewAt(app, '/a');
  await wait(800);
  const ws = await workspace(main);
  const tab = activeTab(ws);
  const route = await main.evaluate(() => location.pathname + location.hash);
  const sidePanel = await main.locator('aside[aria-label="Built-in browser"]').count();
  await shot(app, 'ac2-link-from-dashboard');
  check(
    'AC-2 merge: a link from another mode opens a browser tab in the agents workspace, no side panel',
    loaded &&
      ws.tabs.length === before + 1 &&
      tab?.panes[0] === `browser:1:${pages}/a` &&
      /dashboard/.test(routeBefore) &&
      /agents/.test(route) &&
      sidePanel === 0,
    { loaded, tabs: ws.tabs.length, pane: tab?.panes[0], routeBefore, route, sidePanel }
  );
}

async function backForward(app, main) {
  // page A -> B by a real click inside the page (user activation keeps A in the history)
  await viewDo(
    app,
    '/a',
    `const r = await wc.executeJavaScript("(() => { const b = document.getElementById('to-b').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()");
     const at = { x: Math.round(r.x), y: Math.round(r.y), button: 'left', clickCount: 1 };
     wc.sendInputEvent({ type: 'mouseDown', ...at }); wc.sendInputEvent({ type: 'mouseUp', ...at });`
  );
  const atB = await viewAt(app, '/b');
  await wait(600);
  // mouse side buttons, native input through the DevTools protocol
  const mouse = (suffix, button) =>
    viewDo(
      app,
      suffix,
      `if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
       for (const type of ['mousePressed', 'mouseReleased'])
         await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type, x: 100, y: 100, button: '${button}', clickCount: 1 });
       wc.debugger.detach();`
    );
  await mouse('/b', 'back');
  const mouseBack = await viewAt(app, '/a');
  await wait(500);
  await mouse('/a', 'forward');
  const mouseForward = await viewAt(app, '/b');
  await wait(500);
  check('AC-2 mouse back/forward buttons navigate the page', atB && mouseBack && mouseForward, {
    atB,
    mouseBack,
    mouseForward,
  });
  // keyboard inside the page: Cmd+[ / Cmd+]
  await focusWindow(app);
  const key = (suffix, keyCode) =>
    viewDo(
      app,
      suffix,
      `wc.focus();
       wc.sendInputEvent({ type: 'keyDown', keyCode: '${keyCode}', modifiers: ['meta'] });
       wc.sendInputEvent({ type: 'keyUp', keyCode: '${keyCode}', modifiers: ['meta'] });`
    );
  await key('/b', '[');
  const keyBack = await viewAt(app, '/a');
  await wait(500);
  await key('/a', ']');
  const keyForward = await viewAt(app, '/b');
  await wait(500);
  // toolbar buttons
  await main.getByRole('button', { name: 'Back', exact: true }).first().click();
  const buttonBack = await viewAt(app, '/a');
  const field = await toolbarAt(main, '/a');
  await shot(app, 'ac2-back-forward');
  check(
    'AC-2 keyboard Cmd+[ / Cmd+] inside the page and the toolbar Back button navigate',
    keyBack && keyForward && buttonBack && field.field.endsWith('/a') && field.forward,
    { keyBack, keyForward, buttonBack, ...field }
  );
}

async function tabsAndClose(app, main) {
  // a second browser tab (Cmd+T), page B
  await main.keyboard.press('Meta+t');
  await wait(900);
  await main.keyboard.type(`${pages.replace('http://', '')}/b`);
  await main.keyboard.press('Enter');
  await viewAt(app, '/b');
  await wait(900);
  let ws = await workspace(main);
  const twoTabs = ws.tabs.length;
  await shot(app, 'ac2-two-tabs');

  // Cmd+W typed inside the native page of the active tab (B)
  await focusWindow(app);
  await viewDo(
    app,
    '/b',
    `wc.focus();
     wc.sendInputEvent({ type: 'keyDown', keyCode: 'w', modifiers: ['meta'] });
     wc.sendInputEvent({ type: 'keyUp', keyCode: 'w', modifiers: ['meta'] });`
  );
  await wait(1200);
  ws = await workspace(main);
  const left = activeTab(ws)?.panes[0] ?? null;
  const viewsAfter = await views(app);
  const windowOpen = await app.evaluate(
    ({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().filter((w) => w.getBounds().height > 200).length
  );
  await shot(app, 'ac2-cmdw-in-page');
  check(
    'AC-2 Cmd+W inside the page closes the current tab only (its view goes, the window stays)',
    twoTabs === 2 &&
      ws.tabs.length === 1 &&
      left?.endsWith('/a') &&
      !viewsAfter.some((u) => u.endsWith('/b')) &&
      windowOpen === 1,
    { twoTabs, tabs: ws.tabs.length, left, viewsAfter, windowOpen }
  );

  // Cmd+W while a dialog is open (command palette) leaves the tab behind it alone
  await main.keyboard.press('Meta+p');
  await wait(600);
  const dialogOpen = (await main.locator('[role="dialog"][aria-modal="true"]').count()) > 0;
  await main.keyboard.press('Meta+w');
  await wait(800);
  const tabsWithDialog = (await workspace(main)).tabs.length;
  await main.keyboard.press('Escape');
  await wait(400);
  check(
    'AC-2 Cmd+W with a dialog open does not close the tab behind it',
    dialogOpen && tabsWithDialog === 1,
    { dialogOpen, tabsWithDialog }
  );

  // Cmd+W with the focus in the address bar closes the last tab
  await urlBar(main).click();
  await main.keyboard.press('Meta+w');
  await wait(1200);
  ws = await workspace(main);
  const viewsEnd = await views(app);
  await shot(app, 'ac2-cmdw-in-address-bar');
  check(
    'AC-2 Cmd+W in the address bar closes the current tab',
    ws.tabs.length === 0 && viewsEnd.length === 0,
    {
      tabs: ws.tabs.length,
      viewsEnd,
    }
  );
}

async function parkedPage(app, main) {
  // the retired side panel had a page open: after an update it opens once as a browser tab
  await main.evaluate((url) => localStorage.setItem('devOrbitShellBrowser', url), `${pages}/b`);
  await main.reload();
  await main.getByRole('group', { name: 'Mode' }).waitFor({ timeout: 60_000 });
  const loaded = await viewAt(app, '/b');
  await wait(800);
  const ws = await workspace(main);
  const left = await main.evaluate(() => localStorage.getItem('devOrbitShellBrowser'));
  await shot(app, 'ac2-parked-page');
  check(
    'AC-2 a page parked in the old side panel opens as a browser tab, once',
    loaded && activeTab(ws)?.panes[0]?.endsWith('/b') && left === null,
    { loaded, panes: activeTab(ws)?.panes, left }
  );
}

(async () => {
  const stub = seed();
  const { app, main } = await launch(stub);
  const errors = [];
  main.on(
    'console',
    (m) => m.type() === 'error' && errors.push(`${m.text()} @ ${m.location().url}`)
  );
  try {
    await linkFromOtherMode(app, main);
    await backForward(app, main);
    await tabsAndClose(app, main);
    await parkedPage(app, main);
  } catch (err) {
    check('run', false, String(err?.stack || err));
    await shot(app, 'failure').catch(() => {});
  } finally {
    await app.close();
  }
  fs.writeFileSync(
    path.join(out, 'app-results.json'),
    JSON.stringify({ results, errors }, null, 2)
  );
  console.log(`console errors: ${errors.length}`);
  errors.forEach((e) => console.log(`  ${e}`));
  process.exit(results.every((r) => r.ok) ? 0 : 1);
})();
