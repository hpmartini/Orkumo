/* global document, localStorage -- read inside page.evaluate, in the browser */
// Split any tab and browser tabs (Vertrag 2026-12-10-orkumo-split-browser, AC-1/2/5/6), web build.
// Against the isolated instance (scripts/review/view-wechsel-instance.sh with the workflows and
// cluster modules linked) and the local pages (scripts/review/split-browser-pages.cjs):
//   NODE_PATH=<dir with playwright> node scripts/review/split-browser-e2e.cjs <baseUrl> <pagesUrl> <outDir>
// AC-1: every tab type × Cmd+D / Cmd+Shift+D, inside the workspace and from the type's route:
//   the new empty pane sits right of / below that pane (split tree + bounding boxes), the picker
//   has the focus; the focus before the chord is recorded per cell.
// AC-2: every picker option by keyboard and by mouse. AC-6: screenshots, console errors.
// Writes <outDir>/matrix.md and results.json; exits 1 when one check fails.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const [
  base = 'http://localhost:5691',
  pages = 'http://127.0.0.1:3697',
  out = 'docs/nachweise/split-browser',
] = process.argv.slice(2);
const WS_KEY = 'devOrbitAgentWorkspace.v2';
const AGENT = 'Changelog draft';
const SESSION = 'Pricing page copy';
const CHORD = { right: 'Meta+d', bottom: 'Meta+Shift+d' };
const DIR = { right: 'row', bottom: 'column' };
// Tab types of the contract; `route` is the view's own address (A2: split from there too)
const TYPES = [
  { type: 'Agent' },
  { type: 'VS Code', view: 'code', label: 'VS Code', route: '/code' },
  { type: 'Workflow', view: 'workflows', label: 'Workflows', route: '/workflows' },
  { type: 'Board', view: 'board', label: 'Board', route: '/board' },
  { type: 'Issues', view: 'issues', label: 'Issues', route: '/issues' },
  { type: 'PRs', view: 'pulls', label: 'Pull Requests', route: '/pulls' },
  { type: 'Browser' },
  { type: 'Dashboard', view: 'dashboard', label: 'Dashboard', route: '/dashboard' },
  { type: 'Cluster', view: 'cluster', label: 'Cluster', route: '/cluster' },
];

fs.mkdirSync(out, { recursive: true });
const results = [];
const consoleErrors = [];
const settle = (page, ms = 700) => page.waitForTimeout(ms);
const record = (id, ok, detail) => {
  results.push({ id, ok, ...detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const workspace = (page) =>
  page.evaluate((key) => JSON.parse(localStorage.getItem(key) || '{"tabs":[]}'), WS_KEY);
const activeTab = (ws) => ws.tabs.find((t) => t.id === ws.activeTabId);
/** Parent split of leaf `pane` in `node`, with the leaf's index */
function parentOf(node, pane) {
  if (!node.children) return null;
  const i = node.children.findIndex((c) => c.pane === pane);
  if (i >= 0) return { dir: node.dir, index: i, children: node.children };
  for (const c of node.children) {
    const hit = parentOf(c, pane);
    if (hit) return hit;
  }
  return null;
}
const box = (page, pane) => page.locator(`[data-pane-id="${pane}"]`).first().boundingBox();
/** Where the focus is: role/label/pane of document.activeElement */
const focusOf = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return 'body';
    const pane = el.closest('[data-pane-id]')?.getAttribute('data-pane-id') ?? 'outside panes';
    const what =
      el.getAttribute('role') ||
      el.getAttribute('aria-label') ||
      (el.closest('.xterm') ? 'terminal' : el.tagName.toLowerCase());
    return `${what} @ ${pane}`;
  });

// The server allows 500 API requests a minute (config/defaults.js RATE_LIMIT); a page load makes
// about 30. A person never reloads that often, this run does: it waits instead of getting 429s.
const apiTimes = [];
const API_BUDGET = 400;
async function pace() {
  for (;;) {
    while (apiTimes.length && apiTimes[0] < Date.now() - 60_000) apiTimes.shift();
    if (apiTimes.length < API_BUDGET) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function reset(page) {
  await pace();
  await page.goto(`${base}/agents`);
  // everything: a module (cluster) may leave its own state, e.g. an agent target
  await page.evaluate(() => localStorage.clear());
  await pace();
  await page.goto(`${base}/agents`);
  await page.getByText(AGENT).first().waitFor({ timeout: 60_000 });
  await settle(page, 1200);
}

/** The empty split's own list (the rail is a listbox too) */
const inPicker = (page) => page.locator('[data-pane-id^="empty:"]');
const picker = (page) => page.getByRole('combobox', { name: 'Search agents, sessions and views' });

/** Opens a tab whose only pane is of `t`; returns its pane id with the focus placed inside it */
async function openType(page, t) {
  if (t.type === 'Agent') {
    await page.getByText(AGENT).first().dblclick();
    await settle(page, 1500);
  } else if (t.type === 'Browser') {
    await page.locator('[data-new-browser-tab]').first().click();
    await settle(page);
    await page.getByRole('textbox', { name: 'URL', exact: true }).fill(`${pages}/a`);
    await page.keyboard.press('Enter');
    await settle(page, 1200);
  } else {
    await page.keyboard.press(CHORD.right);
    await settle(page);
    await picker(page).fill(t.label);
    await inPicker(page).getByRole('option', { name: t.label, exact: true }).click();
    await settle(page, 1500);
  }
  const tab = activeTab(await workspace(page));
  const pane = tab?.panes?.[0];
  // put the focus where a user works in that pane
  if (t.type === 'Agent') {
    const term = page.locator(`[data-pane-id="${pane}"] .xterm`).filter({ visible: true });
    const composer = page.locator(`[data-pane-id="${pane}"] textarea`).filter({ visible: true });
    await ((await term.count()) ? term.first() : composer.first()).click();
  } else if (t.type === 'Browser')
    await page
      .locator(`[data-pane-id="${pane}"]`)
      .getByRole('textbox', { name: 'URL', exact: true })
      .click();
  else
    await page
      .locator(`[data-pane-id="${pane}"]`)
      .locator('div')
      .first()
      .click({ position: { x: 40, y: 12 } });
  await settle(page, 300);
  return pane;
}

/** Checks the empty pane beside `pane` after a chord in `zone` */
async function checkSplit(page, id, pane, zone, before, extra = {}) {
  await settle(page, 900);
  const tab = activeTab(await workspace(page));
  const empty = tab?.panes.find((p) => p.startsWith('empty:'));
  const parent = empty && parentOf(tab.root, empty);
  const a = pane && (await box(page, pane));
  const b = empty && (await box(page, empty));
  const placed =
    a && b && (zone === 'right' ? b.x >= a.x + a.width - 4 : b.y >= a.y + a.height - 4);
  const focus = await focusOf(page);
  const pickerFocused = focus === `combobox @ ${empty}`;
  const treeOk =
    !!parent && parent.dir === DIR[zone] && parent.children[parent.index - 1]?.pane === pane;
  const ok = !!empty && treeOk && !!placed && pickerFocused;
  await page.screenshot({ path: path.join(out, `ac1-${id}.png`) });
  record(`AC-1 ${id}`, ok, {
    focusBefore: before,
    focusAfter: focus,
    dir: parent?.dir,
    placed: !!placed,
    ...extra,
  });
}

async function matrix(page) {
  for (const t of TYPES) {
    for (const zone of ['right', 'bottom']) {
      const id = `${t.type.replace(/\s/g, '')}-${zone}`;
      try {
        await reset(page);
        const pane = await openType(page, t);
        const before = await focusOf(page);
        await page.keyboard.press(CHORD[zone]);
        await checkSplit(page, id, pane, zone, before);
      } catch (error) {
        record(`AC-1 ${id}`, false, { error: String(error).split('\n')[0] });
      }
      if (!t.route) continue;
      // from the type's own route: a new tab [view | empty], the agents view shows it
      const rid = `${id}-route`;
      try {
        await reset(page);
        await pace();
        await page.goto(`${base}${t.route}`);
        await settle(page, 2000);
        const before = await focusOf(page);
        await page.keyboard.press(CHORD[zone]);
        await settle(page, 900);
        const onAgents = new URL(page.url()).pathname === '/agents';
        const tab = activeTab(await workspace(page));
        const pane = tab?.panes.find((p) => p.startsWith('view:') && p.endsWith(`:${t.view}`));
        await checkSplit(page, rid, pane, zone, before, { onAgents });
        if (!onAgents) results[results.length - 1].ok = false;
      } catch (error) {
        record(`AC-1 ${rid}`, false, { error: String(error).split('\n')[0] });
      }
    }
  }
}

/** An empty split beside the agent pane, picker focused; returns the empty pane id */
async function emptySplit(page) {
  await reset(page);
  await page.getByText(AGENT).first().dblclick();
  await settle(page, 1500);
  await page.keyboard.press(CHORD.right);
  await settle(page);
  return activeTab(await workspace(page)).panes.find((p) => p.startsWith('empty:'));
}

const paneKind = async (page, empty) => {
  const tab = activeTab(await workspace(page));
  return { panes: tab.panes, stillEmpty: tab.panes.includes(empty) };
};

async function pickerOptions(page) {
  for (const via of ['keyboard', 'mouse']) {
    // session
    let empty = await emptySplit(page);
    if (via === 'keyboard') {
      await picker(page).fill(SESSION);
      await page.keyboard.press('Enter');
    } else {
      await inPicker(page).getByRole('option').filter({ hasText: SESSION }).first().click();
    }
    await settle(page, 1500);
    let k = await paneKind(page, empty);
    record(
      `AC-2 session-${via}`,
      !k.stillEmpty && k.panes.length === 2 && !k.panes.some((p) => p.includes(':')),
      k
    );
    await page.screenshot({ path: path.join(out, `ac2-session-${via}.png`) });

    // a view: Issues
    empty = await emptySplit(page);
    if (via === 'keyboard') {
      await picker(page).fill('issu');
      await page.keyboard.press('Enter');
    } else {
      await inPicker(page).getByRole('option', { name: 'Issues', exact: true }).click();
    }
    await settle(page, 1500);
    k = await paneKind(page, empty);
    record(
      `AC-2 view-${via}`,
      !k.stillEmpty && k.panes.some((p) => /^view:\d+:issues$/.test(p)),
      k
    );
    await page.screenshot({ path: path.join(out, `ac2-view-${via}.png`) });

    // browser
    empty = await emptySplit(page);
    if (via === 'keyboard') {
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
    } else {
      await inPicker(page).getByRole('option', { name: 'Browser', exact: true }).click();
    }
    await settle(page, 900);
    k = await paneKind(page, empty);
    const urlFocused = (await focusOf(page)).startsWith('URL');
    record(
      `AC-2 browser-${via}`,
      !k.stillEmpty && k.panes.some((p) => p.startsWith('browser:')) && urlFocused,
      { ...k, urlFocused }
    );
    await page.screenshot({ path: path.join(out, `ac2-browser-${via}.png`) });

    // new agent: the composer opens for the tab's project; its dispatch fills the split
    empty = await emptySplit(page);
    if (via === 'keyboard') {
      await page.keyboard.press('Home');
      await page.keyboard.press('Enter');
    } else {
      await inPicker(page)
        .getByRole('option', { name: /^New agent/ })
        .first()
        .click();
    }
    await settle(page, 900);
    const composer = page.getByRole('dialog').filter({ visible: true }).first();
    const composerOpen = (await composer.count()) > 0;
    await page.screenshot({ path: path.join(out, `ac2-agent-${via}-composer.png`) });
    let filled = false;
    let detail = { composerOpen };
    if (composerOpen) {
      await page.keyboard.type(`Split check via ${via}`);
      await page.keyboard.press('Meta+Enter');
      for (let i = 0; i < 20 && !filled; i++) {
        await settle(page, 750);
        k = await paneKind(page, empty);
        filled = !k.stillEmpty && k.panes.length === 2;
      }
      detail = { ...detail, ...k };
    }
    record(`AC-2 agent-${via}`, composerOpen && filled, detail);
    await page.screenshot({ path: path.join(out, `ac2-agent-${via}.png`) });
  }

  // keyboard details: Esc clears the query first, then closes the split
  const empty = await emptySplit(page);
  await picker(page).fill('zzzz-no-match');
  await settle(page, 300);
  await page.screenshot({ path: path.join(out, 'ac6-picker-no-match.png') });
  const noMatch = await page.getByText('Nothing matches').count();
  await page.keyboard.press('Escape');
  const cleared = (await picker(page).inputValue()) === '';
  await page.keyboard.press('Escape');
  await settle(page, 600);
  const closed = !(await paneKind(page, empty)).stillEmpty;
  record('AC-2 esc', noMatch > 0 && cleared && closed, { noMatch, cleared, closed });
}

async function browserTab(page) {
  await reset(page);
  // shortcut opens it as well as "+" (Cmd+T is the browser's own in a web build: checked in Electron)
  await page.locator('[data-new-browser-tab]').first().click();
  await settle(page);
  await page.screenshot({ path: path.join(out, 'ac5-empty-browser-tab.png') });
  const focus = await focusOf(page);
  await page.keyboard.type('javascript:alert(1)');
  await page.keyboard.press('Enter');
  await settle(page, 300);
  const refused = await page.getByText('Only http and https addresses can be opened').count();
  await page.screenshot({ path: path.join(out, 'ac6-browser-refused.png') });
  await page
    .getByRole('textbox', { name: 'URL', exact: true })
    .fill(`${pages.replace('http://', '')}/a`);
  await page.keyboard.press('Enter');
  await settle(page, 1500);
  const frame = page.frameLocator('iframe[title="App Preview"]');
  const loaded = await frame.getByRole('heading', { name: 'Page A' }).count();
  await page.screenshot({ path: path.join(out, 'ac5-browser-loaded.png') });
  const tabTitle = await page.locator('[data-tab-id]').filter({ hasText: '127.0.0.1' }).count();
  record(
    'AC-5 web: "+" opens a focused address field, typed URL loads',
    focus.startsWith('URL') && refused > 0 && loaded > 0,
    {
      focus,
      refused,
      loaded,
      tabTitle,
    }
  );
  // reload: the address survives
  await pace();
  await page.reload();
  await settle(page, 2500);
  const kept = await page
    .frameLocator('iframe[title="App Preview"]')
    .getByRole('heading', { name: 'Page A' })
    .count();
  record('AC-5 web: address kept over a reload', kept > 0, { kept });
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
  page.on(
    'request',
    (r) => new URL(r.url()).pathname.startsWith('/api') && apiTimes.push(Date.now())
  );
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  // a failed request is logged without its URL: keep it next to the console line
  page.on(
    'response',
    (r) => r.status() >= 400 && consoleErrors.push(`HTTP ${r.status()} ${r.url()}`)
  );
  await matrix(page);
  await pickerOptions(page);
  await browserTab(page);
  await browser.close();

  const failed = results.filter((r) => !r.ok);
  fs.writeFileSync(
    path.join(out, 'results.json'),
    JSON.stringify({ results, consoleErrors }, null, 2)
  );
  const md = [
    '| Check | Result | Focus before | Focus after | Detail |',
    '|---|---|---|---|---|',
    ...results.map(
      (r) =>
        `| ${r.id} | ${r.ok ? 'ok' : 'FAIL'} | ${r.focusBefore ?? ''} | ${r.focusAfter ?? ''} | ${JSON.stringify(
          Object.fromEntries(
            Object.entries(r).filter(
              ([k]) => !['id', 'ok', 'focusBefore', 'focusAfter'].includes(k)
            )
          )
        ).replace(/\|/g, '\\|')} |`
    ),
    '',
    `Console errors: ${consoleErrors.length}`,
    ...consoleErrors.map((e) => `- ${e.replace(/\n/g, ' ')}`),
  ].join('\n');
  fs.writeFileSync(path.join(out, 'matrix.md'), md + '\n');
  console.log(
    `${results.length - failed.length}/${results.length} ok, console errors ${consoleErrors.length}`
  );
  process.exit(failed.length ? 1 : 0);
})();
