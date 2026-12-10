/* global document, localStorage -- read inside page.evaluate, in the renderer */
// Split and browser tabs against the packaged app (Vertrag 2026-12-10-orkumo-split-browser):
//   AC-3: a changed split shortcut works at once and after a restart (the real settings.json,
//         seeded as a file from before the split shortcuts); a taken key is refused (AC-4)
//   AC-5: new browser tab by shortcut and "+", a typed URL loads in the native view, Back works,
//         also after a page that redirects on load
//   AC-1 (Browser cell, native view): Cmd+D typed inside the page splits beside the browser pane
//         and the picker gets the keyboard
// Usage: APP_DIR=<repo> VITE_DEV_SERVER_URL=<vite> NODE_PATH=<dir with playwright> \
//          node scripts/review/split-browser-app-e2e.cjs <electron binary> <outDir> <home> <port> <pagesUrl>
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
const focusOf = (main) =>
  main.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return 'body';
    const pane = el.closest('[data-pane-id]')?.getAttribute('data-pane-id') ?? 'outside panes';
    return `${el.getAttribute('role') || el.getAttribute('aria-label') || el.tagName} @ ${pane}`;
  });
/** URLs of the native views of the main window */
const views = (app) =>
  app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.getBounds().height > 200);
    return (w.contentView?.children || [])
      .filter((k) => k.webContents && k.webContents !== w.webContents)
      .map((k) => k.webContents.getURL());
  });
/** Page and history of the first native view, with its webContents id */
const firstView = (app) =>
  app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.getBounds().height > 200);
    const wc = (w.contentView?.children || []).find(
      (k) => k.webContents && k.webContents !== w.webContents
    )?.webContents;
    return wc
      ? {
          id: wc.id,
          url: wc.getURL(),
          canGoBack: wc.navigationHistory.canGoBack(),
          canGoForward: wc.navigationHistory.canGoForward(),
        }
      : null;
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
async function browserTabs(app, main) {
  // AC-5: shortcut (macOS default Cmd+T)
  await main.keyboard.press('Meta+t');
  await wait(900);
  let tab = activeTab(await workspace(main));
  const viaShortcut = tab?.panes.length === 1 && tab.panes[0].startsWith('browser:');
  const focus = await focusOf(main);
  await shot(app, 'app-ac5-empty-tab');
  await main.keyboard.type(`${pages.replace('http://', '')}/a`);
  await main.keyboard.press('Enter');
  const loaded = await viewAt(app, '/a');
  await wait(800);
  await shot(app, 'app-ac5-page-a');
  check(
    'AC-5 shortcut opens a browser tab with the focused address field, typed URL loads',
    viaShortcut && focus.startsWith('URL') && loaded,
    {
      viaShortcut,
      focus,
      loaded,
    }
  );

  // link inside the page, clicked with real input: a scripted click has no user activation, and
  // Chromium then marks the page it leaves as skippable, so Back would skip it
  await app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.getBounds().height > 200);
    const wc = (w.contentView?.children || []).find(
      (k) => k.webContents && k.webContents !== w.webContents
    ).webContents;
    const r = await wc.executeJavaScript(
      "(() => { const b = document.getElementById('to-b').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()"
    );
    const at = { x: Math.round(r.x), y: Math.round(r.y), button: 'left', clickCount: 1 };
    wc.sendInputEvent({ type: 'mouseDown', ...at });
    wc.sendInputEvent({ type: 'mouseUp', ...at });
  });
  const atB = await viewAt(app, '/b');
  await wait(500);
  await main.getByRole('button', { name: 'Back', exact: true }).click();
  const backToA = await viewAt(app, '/a');
  const toolbar = await toolbarAt(main, '/a');
  await shot(app, 'app-ac5-back');
  check(
    'AC-5 Back returns to the previous page, address and Forward follow',
    atB && backToA && toolbar.field.endsWith('/a') && toolbar.forward,
    { atB, backToA, ...toolbar }
  );

  // a page that replaces itself on load: Back still lands on /a, the address shows /b
  await main.getByRole('textbox', { name: 'URL', exact: true }).fill(`${pages}/redirect`);
  await main.keyboard.press('Enter');
  const redirected = await viewAt(app, '/b');
  // Back only after the replaced page reported itself (address /b), or Back can race the replace
  await toolbarAt(main, '/b');
  await wait(1200);
  const field = await main.getByRole('textbox', { name: 'URL', exact: true }).inputValue();
  const entries = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.getBounds().height > 200);
    const h = (w.contentView?.children || []).find(
      (k) => k.webContents && k.webContents !== w.webContents
    ).webContents.navigationHistory;
    return {
      at: h.getActiveIndex(),
      urls: h.getAllEntries().map((e) => e.url.replace(/^.*\//, '/')),
    };
  });
  await main.getByRole('button', { name: 'Back', exact: true }).click();
  const backAfterRedirect = await viewAt(app, '/a');
  check(
    'AC-5 redirecting page: address follows, Back works',
    redirected && field.endsWith('/b') && backAfterRedirect,
    {
      redirected,
      field,
      backAfterRedirect,
      entries,
    }
  );

  // "+" opens another empty tab
  await main.locator('[data-new-browser-tab]').first().click();
  await wait(900);
  tab = activeTab(await workspace(main));
  const ws = await workspace(main);
  check(
    'AC-5 "+" opens a second, empty browser tab',
    ws.tabs.length === 2 &&
      tab.panes[0].startsWith('browser:') &&
      (await focusOf(main)).startsWith('URL'),
    {
      tabs: ws.tabs.length,
    }
  );
  await shot(app, 'app-ac5-plus');
}

async function chordInsideView(app, main) {
  // back to the tab with page A, focus the page itself, type Cmd+D there
  await main.locator('[data-tab-id]').first().click();
  await wait(800);
  const before = activeTab(await workspace(main));
  const browserPane = before.panes[0];
  const viewBefore = await firstView(app);
  // the OS gives focus to whatever app the person last clicked: take it back before typing
  for (let i = 0; i < 20; i++) {
    const has = await app.evaluate(({ app: electronApp, BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.getBounds().height > 200);
      electronApp.focus({ steal: true });
      w.focus();
      return w.isFocused();
    });
    if (has) break;
    await wait(250);
  }
  const focused = await app.evaluate(({ app: electronApp, BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.getBounds().height > 200);
    // focus is per window: without it no webContents reports focus, whichever has the keys
    electronApp.focus({ steal: true });
    w.focus();
    const v = (w.contentView?.children || []).find(
      (k) => k.webContents && k.webContents !== w.webContents
    );
    v.webContents.focus();
    v.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'd', modifiers: ['meta'] });
    v.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'd', modifiers: ['meta'] });
    return true;
  });
  await wait(1200);
  const tab = activeTab(await workspace(main));
  const empty = tab.panes.find((p) => p.startsWith('empty:'));
  let mainFocused = false;
  for (let i = 0; i < 10 && !mainFocused; i++) {
    mainFocused = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((x) => x.getBounds().height > 200)
        .webContents.isFocused()
    );
    if (!mainFocused) await wait(200);
  }
  const windowFocused = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((x) => x.getBounds().height > 200)
      .isFocused()
  );
  const focus = await focusOf(main);
  await shot(app, 'app-ac1-browser-native-right');
  check(
    'AC-1 Browser (native view focused): Cmd+D splits beside the browser pane, picker has the keys',
    focused &&
      !!empty &&
      tab.panes[0] === browserPane &&
      mainFocused &&
      focus === `combobox @ ${empty}`,
    { panes: tab.panes, mainFocused, windowFocused, focus }
  );
  // typing goes to the picker, not to the page
  await main.keyboard.type('boa');
  const typed = await main
    .getByRole('combobox', { name: 'Search agents, sessions and views' })
    .inputValue();
  check('AC-1 Browser: keys after the chord reach the picker', typed === 'boa', { typed });
  // the split remounts the browser pane: it keeps its native view, page and history
  await wait(1500);
  const viewAfter = await firstView(app);
  const toolbarAfter = viewBefore
    ? await toolbarAt(main, viewBefore.url.replace(/^.*\//, '/'))
    : null;
  check(
    'AC-1 Browser: the split pane keeps its page and history',
    !!viewBefore &&
      viewAfter?.id === viewBefore.id &&
      viewAfter.url === viewBefore.url &&
      viewAfter.canGoForward === viewBefore.canGoForward &&
      viewAfter.canGoBack === viewBefore.canGoBack &&
      toolbarAfter?.field === viewBefore.url &&
      toolbarAfter.forward === viewBefore.canGoForward,
    { viewBefore, viewAfter, toolbarAfter }
  );
  await main.keyboard.press('Escape');
  await main.keyboard.press('Escape');
}

async function changeShortcut(app, main) {
  await main.keyboard.press('Meta+,');
  await main.locator('[data-shortcut="splitRight"]').waitFor({ timeout: 15_000 });
  await main.locator('[data-shortcut="splitRight"]').scrollIntoViewIfNeeded();
  await main.locator('[data-shortcut="splitRight"]').click();
  // taken: Cmd+P is the command palette
  await main.keyboard.press('Meta+p');
  await wait(300);
  const refused = await main
    .locator('[data-shortcut-note="splitRight"]')
    .textContent()
    .catch(() => '');
  await shot(app, 'app-ac4-refused');
  check('AC-4 settings refuse a key that is already used', /Command palette/.test(refused ?? ''), {
    refused,
  });
  await main.keyboard.press('Meta+Alt+k');
  await wait(300);
  const label = await main.locator('[data-shortcut="splitRight"]').textContent();
  await main.getByRole('button', { name: 'Save', exact: true }).last().click();
  await wait(1200);
  await shot(app, 'app-ac3-saved');
  const saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8')).keyboardShortcuts;
  check(
    'AC-3 new key saved to settings.json (old file merged, removed action dropped)',
    saved.splitRight?.key === 'k' &&
      saved.splitRight?.modifiers?.alt &&
      !saved.toggleSidebar &&
      saved.goToDashboard?.key === 'h',
    {
      label,
      splitRight: saved.splitRight,
      keys: Object.keys(saved),
    }
  );
  await main.getByRole('button', { name: 'Close', exact: true }).last().click();
  await wait(600);
}

async function splitWorks(main, chord) {
  const before = (await workspace(main)).tabs.reduce((n, t) => n + t.panes.length, 0);
  await main.keyboard.press(chord);
  await wait(1000);
  const ws = await workspace(main);
  const after = ws.tabs.reduce((n, t) => n + t.panes.length, 0);
  const empty = activeTab(ws)?.panes.some((p) => p.startsWith('empty:'));
  // leave no empty split behind
  if (empty) {
    await main.keyboard.press('Escape');
    await main.keyboard.press('Escape');
    await wait(500);
  }
  return after === before + 1 && !!empty;
}

(async () => {
  const stub = seed();
  let { app, main } = await launch(stub);
  const errors = [];
  main.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  try {
    await browserTabs(app, main);
    await chordInsideView(app, main);
    await changeShortcut(app, main);
    const newKey = await splitWorks(main, 'Meta+Alt+k');
    const oldKey = await splitWorks(main, 'Meta+d');
    check('AC-3 changed key splits at once, the old one no longer does', newKey && !oldKey, {
      newKey,
      oldKey,
    });
  } finally {
    await app.close();
  }
  await wait(1500);
  ({ app, main } = await launch(stub));
  main.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  try {
    const afterRestart = await splitWorks(main, 'Meta+Alt+k');
    await shot(app, 'app-ac3-after-restart');
    check('AC-3 changed key still splits after a restart', afterRestart, { afterRestart });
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
