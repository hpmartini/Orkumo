/* global document, localStorage, window -- read inside page.evaluate, in the browser */
// View switches × agents-view state (Vertrag 2026-12-10-orkumo-view-wechsel-zustand, AC-1/3/4/5).
// Against the isolated instance (scripts/review/view-wechsel-instance.sh, synthetic fixture):
//   NODE_PATH=<dir with playwright> node scripts/review/view-wechsel-e2e.cjs <baseUrl> <outDir> <label>
// Builds a split tab (Changelog draft | Release 4.2 orchestrator) with a non-default state in all
// five elements (draft, split, scroll, thread, pane selection), runs every view switch and checks
// each element afterwards; also whether the pane DOM survived (a lost mark = remounted).
// The switch list covers every activity-bar entry found at run time (guard: a new mode is a new row).
// Writes <outDir>/matrix-<label>.md and .json; exits 1 when one cell fails.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const [base = 'http://localhost:5681', out = 'docs/nachweise/view-wechsel', label = 'run'] =
  process.argv.slice(2);
const LEFT = '18191bfa'; // Changelog draft: long transcript, the scrolled pane
const RIGHT = 'd5637067'; // Release 4.2 orchestrator: threads, inbox, status
const THREAD = 'Shop · Checkout flow';
const SPLIT = 0.3; // share of the left pane after the drag
const WS_KEY = 'devOrbitAgentWorkspace.v2';
// the thread the orchestrator pane opens by itself (its waiting question): a reset lands there too
let autoThread = '';

const pane = (page, id) => page.locator(`[data-chat-pane][data-agent-pane="${id}"]`);
const activity = (page) => page.locator('nav').filter({ has: page.getByRole('button', { name: 'Agents', exact: true }) }).first();
const settle = (page, ms = 1200) => page.waitForTimeout(ms);
const backToAgents = (page) => activity(page).getByRole('button', { name: 'Agents', exact: true }).click();

async function openSplit(page) {
  await page.goto(`${base}/agents`);
  await page.getByText('Changelog draft').first().waitFor({ timeout: 60_000 });
  await page.getByText('Changelog draft').first().dblclick();
  await settle(page, 800);
  await page.getByText('Release 4.2 orchestrator').first().dblclick();
  await settle(page, 800);
  await page.locator('[data-tab-id="t2"]').hover();
  await page.getByRole('button', { name: 'Split Release 4.2 orchestrator right' }).click();
  await settle(page, 800);
  // a third agent as its own tab, for the tab switch
  await page.getByText('Pricing page copy').first().dblclick();
  await settle(page, 800);
  await page.locator('[data-tab-id="t1"]').click();
  await pane(page, LEFT).waitFor({ timeout: 20_000 });
  await pane(page, RIGHT).waitFor({ timeout: 20_000 });
  await settle(page, 1500);
  autoThread = ((await capture(page)).right.thread ?? '').replace(/^To: /, '');
}

/** Puts every element into its non-default value (again: a reset of the last switch is undone) */
async function applyState(page) {
  // split 30/70
  const sep = page.locator('#agent-tabpanel-t1 [data-separator]').first();
  const group = await page.locator('#agent-tabpanel-t1 [data-group]').first().boundingBox();
  const box = await sep.boundingBox();
  if (group && box) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(group.x + group.width * SPLIT, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
  }
  // a thread neither Main nor the one the pane opens by itself: its list row (wide pane) or its
  // reply marker in the log; a thread of a collapsed list group is not shown, then another one
  const name = (t) => (t ?? '').replace(/^To: /, '');
  const current = name((await capture(page)).right.thread);
  const isDefault = (t) => !t || t.startsWith('Main') || (autoThread && t.startsWith(autoThread));
  if (isDefault(current)) {
    if (current.startsWith('Main') === false) {
      // to Main first: the reply markers are in its log
      const main = pane(page, RIGHT).locator('[data-thread-row="main"], [role=tab]').filter({ hasText: /^Main/ });
      if (await main.count()) await main.first().click();
      await settle(page, 600);
    }
    const shown = pane(page, RIGHT)
      .locator('[data-thread-row]:not([data-thread-row="main"]), button[data-thread-marker]')
      .filter({ visible: true });
    // a narrow pane hides its thread list: the header's thread menu holds the same rows
    if (!(await shown.count())) {
      await pane(page, RIGHT).getByRole('button', { name: /^All threads/ }).first().click();
      await settle(page, 500);
      const row = page.getByRole('button', { name: THREAD }).filter({ visible: true }).or(page.getByRole('menuitem', { name: THREAD }).filter({ visible: true }));
      if (await row.count()) {
        await row.first().click();
        await settle(page, 600);
        return applyRest(page);
      }
    }
    await shown.first().waitFor({ timeout: 8000 });
    const texts = await shown.allTextContents();
    const pick = texts.findIndex((t) => t.includes(THREAD) && !(autoThread && t.includes(autoThread)));
    const other = texts.findIndex((t) => !(autoThread && t.includes(autoThread)));
    await shown.nth(pick >= 0 ? pick : Math.max(0, other)).click();
  }
  await settle(page, 600);
  return applyRest(page);
}

/** Drafts, scroll and pane selection: the rest of the non-default state */
async function applyRest(page) {
  // drafts (typed, as a person would)
  for (const [id, text] of [
    [RIGHT, 'Entwurf rechts im Thread'],
    [LEFT, 'Entwurf links'],
  ]) {
    const ta = pane(page, id).locator('textarea').first();
    await ta.click();
    await ta.fill('');
    await ta.pressSequentially(text, { delay: 5 });
  }
  // scroll the long transcript up to its middle with the wheel (only a reader's scroll lets go
  // of the end, useFollowLog), unless it is there already
  const log = pane(page, LEFT).locator('[role=log]').first();
  const at = await log.evaluate((el) => ({ top: el.scrollTop, max: el.scrollHeight - el.clientHeight }));
  if (at.max - at.top < 200) {
    const lb = await log.boundingBox();
    await page.mouse.move(lb.x + lb.width / 2, lb.y + lb.height / 2);
    for (let i = 0; i < 6; i++) {
      await page.mouse.wheel(0, -300);
      await page.waitForTimeout(80);
    }
    await settle(page, 600);
  }
  // the left pane is the selected one (typing there last focused it)
  await pane(page, LEFT).locator('textarea').first().click();
  await settle(page, 800);
}

async function capture(page) {
  return page.evaluate(
    ({ LEFT, RIGHT, WS_KEY }) => {
      const ws = JSON.parse(localStorage.getItem(WS_KEY) || '{}');
      const tab = (ws.tabs || []).find((t) => t.id === 't1');
      const paneEl = (id) => document.querySelector(`[data-chat-pane][data-agent-pane="${id}"]`);
      const group = document.querySelector('#agent-tabpanel-t1 [data-group]');
      const panels = [...document.querySelectorAll('#agent-tabpanel-t1 [data-panel]')];
      const gw = group?.getBoundingClientRect().width || 0;
      const one = (id) => {
        const el = paneEl(id);
        const log = el?.querySelector('[role=log]');
        return {
          mounted: !!el,
          draft: el?.querySelector('textarea')?.value ?? null,
          scroll: log ? Math.round(log.scrollTop) : null,
          scrollMax: log ? Math.round(log.scrollHeight - log.clientHeight) : null,
          // what the reader sees at the top of the log: a reflow (other width) moves the pixel
          // offset but keeps this, the browser's scroll anchoring
          anchor: (() => {
            if (!log) return null;
            const r = log.getBoundingClientRect();
            if (!r.width) return null;
            let hit = document.elementFromPoint(r.left + r.width / 2, r.top + 12);
            while (hit && hit.parentElement && hit.parentElement !== log && hit.parentElement.parentElement !== log) hit = hit.parentElement;
            return hit && log.contains(hit) ? (hit.textContent || '').trim().slice(0, 60) : null;
          })(),
          thread:
            el?.querySelector('[data-thread-row][aria-current="true"]')?.textContent?.trim() ??
            el?.querySelector('[data-composer-target]')?.textContent?.trim() ??
            null,
          markPane: el?.__vw ?? null,
          markInput: el?.querySelector('textarea')?.__vw ?? null,
        };
      };
      return {
        tree: JSON.stringify(tab?.root ?? null),
        activeTab: ws.activeTabId ?? null,
        activePane: tab?.activeSessionId ?? null,
        domActive: document.querySelector('#agent-tabpanel-t1 [data-pane-active="true"]')?.getAttribute('data-agent-pane') ?? null,
        orientation: group?.getAttribute('aria-orientation') ?? (group ? window.getComputedStyle(group).flexDirection : null),
        leftShare: gw && panels[0] ? Math.round((panels[0].getBoundingClientRect().width / gw) * 100) : null,
        markPanel: panels[0]?.__vw ?? null,
        left: one(LEFT),
        right: one(RIGHT),
      };
    },
    { LEFT, RIGHT, WS_KEY }
  );
}

async function mark(page, token) {
  await page.evaluate((token) => {
    for (const el of document.querySelectorAll('[data-chat-pane], [data-chat-pane] textarea, #agent-tabpanel-t1 [data-panel]'))
      el.__vw = token;
  }, token);
}

/** The five elements of the contract: same as before the switch? */
function compare(before, after, token) {
  const same = (a, b) => a === b;
  const near = (a, b, d) => a !== null && b !== null && Math.abs(a - b) <= d;
  const draft = same(before.left.draft, after.left.draft) && same(before.right.draft, after.right.draft);
  const split =
    same(before.tree, after.tree) && same(before.orientation, after.orientation) && near(before.leftShare, after.leftShare, 2);
  // both logs; the right one is in a short thread (often 0/0), the left one is scrolled up
  const scroll = near(before.left.scroll, after.left.scroll, 4) && near(before.right.scroll, after.right.scroll, 4);
  const thread = same(before.right.thread, after.right.thread) && same(before.left.thread, after.left.thread);
  const selection = same(before.activePane, after.activePane) && same(before.activeTab, after.activeTab) && same(before.domActive, after.domActive);
  const remount =
    after.left.markPane !== token || after.right.markPane !== token || after.left.markInput !== token || after.markPanel !== token;
  return { draft, split, scroll, thread, selection, remount };
}

const click = (name, opts = {}) => (page) => page.getByRole('button', { name, exact: true, ...opts }).first().click();
const activityClick = (name) => (page) => activity(page).getByRole('button', { name, exact: true }).click();
const press = (key) => (page) => page.keyboard.press(key);
/** Clicks a pane header action; a narrow header moves it into the "Pane actions" menu */
async function paneAction(page, id, name) {
  const head = page.locator(`[data-agent-pane="${id}"]`);
  const direct = head.getByRole('button', { name }).filter({ visible: true });
  if (await direct.count()) return direct.first().click();
  await head.getByRole('button', { name: 'Pane actions' }).first().click();
  await page.getByRole('menuitem', { name }).or(page.locator('[role=menu] button').filter({ hasText: name })).first().click();
}

async function viaPalette(page, title) {
  await page.keyboard.press('Meta+p');
  const dialog = page.locator('[role=dialog]:visible').last();
  await dialog.waitFor();
  // under load the dialog shows before its input takes focus: typing early lands in the composer
  await dialog.locator('input').first().waitFor();
  await page.waitForFunction(() => document.activeElement?.closest('[role=dialog]'));
  await page.keyboard.type(title, { delay: 10 });
  await dialog.getByText(title, { exact: true }).first().click();
}

/** Every switch found in the code (docs: NACHWEISE.md, AC-1); activity-bar modes are added at run time */
function staticSwitches() {
  return [
    { id: 'title:dashboard', src: 'App.tsx:130 TitleBar rocket → /dashboard', go: click('Open dashboard'), back: backToAgents },
    {
      id: 'route:usage',
      src: 'App.tsx:368 UsageCard → /usage',
      go: async (page) => {
        await click('Open dashboard')(page);
        await settle(page, 600);
        await page.getByRole('button', { name: 'Open usage details' }).first().click();
      },
      back: backToAgents,
    },
    {
      id: 'dialog:settings',
      src: 'App.tsx:469 AdminPanel (Settings)',
      go: activityClick('Settings'),
      back: (page) => page.mouse.click(8, 450), // its backdrop closes it
    },
    { id: 'dialog:palette', src: 'App.tsx:262 command palette (⌘P)', go: press('Meta+p'), back: press('Escape') },
    {
      id: 'palette:board→agents',
      src: 'App.tsx:231 palette "Open board", then "Open agents view"',
      go: (page) => viaPalette(page, 'Open board'),
      back: (page) => viaPalette(page, 'Open agents view'),
    },
    { id: 'dialog:new-task', src: 'AgentsView.tsx:3464 TaskComposerModal', go: click('New task', { exact: false }), back: press('Escape') },
    { id: 'dialog:main-agent', src: 'AgentsView.tsx:3392 MainAgentDialog', go: click('Open main agent'), back: press('Escape') },
    {
      id: 'tab:click',
      src: 'AgentWorkspace.tsx:966 agent tab t2 → t1',
      go: (page) => page.locator('[data-tab-id="t2"]').click(),
      back: (page) => page.locator('[data-tab-id="t1"]').click(),
    },
    { id: 'tab:cmd-digit', src: 'AgentWorkspace.tsx:357 ⌘2 → ⌘1', go: press('Meta+2'), back: press('Meta+1') },
    {
      id: 'tab:from-route',
      src: 'AgentsView.tsx:3315 tab picked on another route (board → t1)',
      go: activityClick('Board'),
      back: (page) => page.locator('[data-tab-id="t1"]').click(),
    },
    {
      id: 'pane:inbox',
      select: RIGHT,
      src: 'PaneMailbox.tsx:805 Inbox in the orchestrator pane',
      go: (page) => pane(page, RIGHT).getByRole('button', { name: /^Inbox/ }).first().click(),
      back: (page) => pane(page, RIGHT).getByRole('button', { name: /^Inbox/ }).first().click(),
    },
    {
      id: 'pane:status',
      select: RIGHT,
      src: 'PaneModeActions.tsx:110 "Show in Status" (module pane view)',
      go: (page) => pane(page, RIGHT).getByRole('button', { name: /^Show in / }).first().click(),
      back: (page) => pane(page, RIGHT).getByRole('button', { name: /^Show in / }).first().click(),
    },
    {
      id: 'pane:terminal↔ui',
      select: RIGHT,
      src: 'AgentWorkspace.tsx:587 Terminal view ↔ UI view',
      go: (page) => paneAction(page, RIGHT, 'Terminal view'),
      back: (page) => paneAction(page, RIGHT, 'UI view'),
    },
    {
      id: 'pane:terminal↔ui (links)',
      select: LEFT,
      src: 'AgentWorkspace.tsx:587 Terminal view ↔ UI view, in the scrolled-up pane',
      go: (page) => paneAction(page, LEFT, 'Terminal view'),
      back: (page) => paneAction(page, LEFT, 'UI view'),
    },
    {
      id: 'panel:peek',
      src: 'AgentsView.tsx:3366 PeekPanel beside the workspace (rail Peek, toggled)',
      go: async (page) => {
        // the rail holds the Peek buttons: open it if a previous switch left it closed
        if (!(await page.getByRole('button', { name: 'Peek' }).count())) await page.keyboard.press('Meta+b');
        await page.getByRole('button', { name: 'Peek' }).nth(4).click();
      },
      back: (page) => page.getByTitle('Close (Esc / Space)').filter({ visible: true }).first().click(),
    },
    {
      id: 'palette:reload-modules',
      src: 'App.tsx:249 palette "Reload modules" (modes refetched)',
      go: (page) => viaPalette(page, 'Reload modules'),
      back: (page) => settle(page, 1500),
    },
    { id: 'rail:toggle', src: 'AgentsView.tsx toggleRail (⌘B)', go: press('Meta+b'), back: press('Meta+b') },
    {
      id: 'window:narrow',
      src: 'AgentWorkspace.tsx:640 window narrower than two panes',
      // no view switch: a new width reflows the log, the pixel offset of the reader's place is
      // useFollowLog's (scroll anchoring), outside this contract; the remount it caused is not
      check: ['draft', 'split', 'thread', 'selection'],
      go: (page) => page.setViewportSize({ width: 1150, height: 860 }),
      back: (page) => page.setViewportSize({ width: 1600, height: 860 }),
    },
    {
      // last: it closes the third agent's tab. The split pane goes and comes back as a column
      id: 'tree:split+close',
      // a layout edit, no view switch: the panes remount (tree changes), drafts and threads come
      // back from the pane memory; scroll restarts at the end and closing selects the neighbour
      check: ['draft', 'split', 'thread'],
      src: 'AgentWorkspace.tsx onSplit / onClosePane: a third pane into the split tab, closed again',
      go: async (page) => {
        // the split control is on the active tab: it joins its agent to the tab before it
        await page.locator('[data-tab-id="t2"]').click();
        await page.locator('[data-tab-id="t2"]').hover();
        await page.getByRole('button', { name: 'Split Pricing page copy right' }).click();
      },
      back: (page) => page.getByRole('button', { name: 'Close Pricing page copy' }).filter({ visible: true }).first().click(),
    },
  ];
}

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const context = await browser.newContext({ viewport: { width: 1600, height: 860 } });
  // AC-5: live sockets and event streams, counted by wrapping their constructors
  await context.addInitScript(() => {
    const live = (window.__vwLive = { ws: new Set(), es: new Set() });
    const wrap = (Orig, set) =>
      class extends Orig {
        constructor(...args) {
          super(...args);
          set.add(this);
          this.addEventListener('close', () => set.delete(this));
          this.addEventListener('error', () => this.readyState === 2 && set.delete(this));
        }
      };
    window.WebSocket = wrap(window.WebSocket, live.ws);
    if (window.EventSource) window.EventSource = wrap(window.EventSource, live.es);
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await openSplit(page);

  if (process.env.VW_AC5) {
    // listeners on window and document (CDP, what DevTools shows) and DOM nodes
    const cdp = await page.context().newCDPSession(page);
    const listeners = async (expr) => {
      const { result } = await cdp.send('Runtime.evaluate', { expression: expr });
      const { listeners: l } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId });
      await cdp.send('Runtime.releaseObject', { objectId: result.objectId });
      return l.length;
    };
    const count = async () => ({
      // after a garbage collection: detached nodes waiting for it are no leak
      gc: await cdp.send('HeapProfiler.collectGarbage').then(() => true),
      listeners: { window: await listeners('window'), document: await listeners('document') },
      nodes: (await cdp.send('Memory.getDOMCounters')).nodes,
      ...(await page.evaluate(() => {
        const urls = (set) => [...set].filter((x) => x.readyState !== 2 && x.readyState !== 3).map((x) => x.url.replace(/^\w+:\/\/[^/]+/, '').replace(/[?#].*$/, ''));
        const by = (list) => list.reduce((m, u) => ((m[u] = (m[u] || 0) + 1), m), {});
        return {
          panes: document.querySelectorAll('[data-agent-pane]').length,
          chatPanes: document.querySelectorAll('[data-chat-pane]').length,
          xterms: document.querySelectorAll('.xterm').length,
          webSockets: by(urls(window.__vwLive.ws)),
          eventSources: by(urls(window.__vwLive.es)),
        };
      })),
    });
    await settle(page, 2000);
    const before = await count();
    const cycle = [
      ...['Board', 'Issues', 'Status', 'Code'].map((m) => ({ go: activityClick(m), back: backToAgents })),
      ...staticSwitches().filter((x) => ['pane:terminal↔ui', 'panel:peek', 'tab:click', 'title:dashboard'].includes(x.id)),
    ];
    let done = 0;
    const run = async (n) => {
      while (done < n) {
        for (const sw of cycle) {
          if (done >= n) break;
          await sw.go(page);
          await settle(page, 700);
          await sw.back(page);
          await settle(page, 700);
          done++;
        }
      }
      await settle(page, 3000);
      return count();
    };
    // a first round renders what is lazy (views, lists); a leak grows from round to round
    const warm = await run(20);
    const after = await run(40);
    const { nodes: n0, ...restBefore } = before;
    const { nodes: n1, ...restAfter } = after;
    const same = JSON.stringify(restBefore) === JSON.stringify(restAfter) && Math.abs(after.nodes - warm.nodes) <= 0.02 * warm.nodes;
    void n0;
    void n1;
    fs.writeFileSync(path.join(out, `ac5-${label}.json`), JSON.stringify({ switches: done, before, after20: warm, after40: after, same, rule: 'sockets, streams, panes, listeners equal before/after; DOM nodes after 40 within 2 % of after 20 (first round renders lazy views)', pageErrors: errors.length }, null, 2));
    console.log(JSON.stringify({ switches: done, before, after20: warm, after40: after, same }, null, 2));
    await browser.close();
    process.exit(same && !errors.length ? 0 : 1);
  }

  const modes = (await activity(page).getByRole('button').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') || e.textContent.trim())))
    .filter((n) => n && !['Agents', 'Settings'].includes(n));
  const switches = [
    ...modes.map((name) => ({ id: `mode:${name}`, src: 'App.tsx:68 HOST_TABS / module modes (activity bar)', go: activityClick(name), back: backToAgents })),
    ...staticSwitches(),
  ];
  const only = process.env.VW_ONLY;
  const rows = [];
  let n = 0;
  for (const sw of switches) {
    if (only && !sw.id.includes(only)) continue;
    const token = `vw${++n}`;
    let before;
    let after;
    let error = null;
    try {
      await applyState(page);
      // in-pane switches act in the right pane: clicking there selects it, so it is selected before
      if (sw.select) {
        await pane(page, sw.select).locator('textarea').first().click();
        await settle(page, 500);
      }
      before = await capture(page);
      await mark(page, token);
      await sw.go(page);
      await settle(page, 1500);
      if (sw.id === 'title:dashboard') await page.screenshot({ path: path.join(out, `${label}-away.png`) });
      await sw.back(page);
      await settle(page, 2500);
      const open = await page.locator('[role=dialog]:visible, [aria-modal=true]:visible').count();
      if (open) throw new Error(`back left ${open} dialog(s) open`);
      after = await capture(page);
    } catch (e) {
      error = String(e.message || e).split('\n').slice(0, 3).join(' ').replace(/\|/g, '/');
      await page.screenshot({ path: path.join(out, `${label}-error-${sw.id.replace(/[^a-z0-9]+/gi, '_')}.png`) }).catch(() => {});
      await page.keyboard.press('Escape').catch(() => {});
      await backToAgents(page).catch(() => {});
      await page.locator('[data-tab-id="t1"]').click().catch(() => {});
      await settle(page, 1000);
      after = after || (await capture(page));
    }
    const result = before ? compare(before, after, token) : null;
    const row = { id: sw.id, src: sw.src, check: sw.check, error, ...result, before, after };
    rows.push(row);
    console.log(JSON.stringify({ id: sw.id, error, ...result }));
    if (sw.id === 'title:dashboard') await page.screenshot({ path: path.join(out, `${label}-back.png`) });
  }

  // AC-4: reload keeps what was persisted before (tree, active tab/pane, pane views)
  await applyState(page);
  const preReload = await capture(page);
  if (process.env.VW_DEBUG) console.error('sizes', await page.evaluate(() => localStorage.getItem('devOrbitPaneSplitSizes')));
  await page.reload();
  await pane(page, LEFT).waitFor({ timeout: 30_000 }).catch(() => {});
  await settle(page, 3000);
  const postReload = await capture(page);
  const reload = {
    id: 'reload',
    src: 'useAgentWorkspace.ts (localStorage) + ui-state store',
    // what is persisted: tree, active tab and pane (before), split sizes (splitSizes.ts, new);
    // drafts, scroll and the open thread live in memory only
    check: ['split', 'selection'],
    ...compare(preReload, postReload, '-'),
    before: preReload,
    after: postReload,
  };
  rows.push(reload);
  console.log(JSON.stringify({ id: 'reload', draft: reload.draft, split: reload.split, scroll: reload.scroll, thread: reload.thread, selection: reload.selection }));

  const ELEMENTS = ['draft', 'split', 'scroll', 'thread', 'selection'];
  const checked = (r) => r.check ?? ELEMENTS;
  const cell = (r, k) => (checked(r).includes(k) ? (r[k] ? '✅' : '❌') : `– (${r[k] ? 'gleich' : 'anders'})`);
  const md = [
    `# View-Wechsel × Zustand (${label})`,
    '',
    `${new Date().toISOString()} · ${base} · Split-Tab Changelog draft | Release 4.2 orchestrator (Fixture)`,
    '',
    '| Wechsel | Quelle | Entwurf | Split | Scroll | Threads | Pane-Auswahl | Remount | Fehler |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map(
      (r) =>
        `| ${r.id} | ${r.src} | ${ELEMENTS.map((k) => cell(r, k)).join(' | ')} | ${r.id === 'reload' ? '–' : r.remount ? 'ja' : 'nein'} | ${r.error ?? ''} |`
    ),
    '',
    '– = nicht geprüft (Klammer: gemessen): reload prüft nur, was persistiert ist; window:narrow und tree:split+close sind keine View-Wechsel (Scroll: Reflow bzw. Remount, useFollowLog).',
    '',
    `Konsolenfehler (pageerror): ${errors.length}`,
  ].join('\n');
  fs.writeFileSync(path.join(out, `matrix-${label}.md`), md + '\n');
  fs.writeFileSync(path.join(out, `matrix-${label}.json`), JSON.stringify({ rows, errors }, null, 1));
  console.log(md);
  await browser.close();
  const failed = rows.some((r) => r.error || !checked(r).every((k) => r[k]));
  process.exit(failed ? 1 : 0);
})();
