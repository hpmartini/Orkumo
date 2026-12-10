/* global document, window, NodeFilter, CSS -- read inside page.evaluate, in the browser */
// Scroll place of each chat pane (contract 2026-12-10-orkumo-folge-themen-scroll, AC-5) against
// the isolated view-switch instance (scripts/review/view-wechsel-instance.sh, synthetic fixture):
//   NODE_PATH=<dir with playwright> node scripts/review/scroll-e2e.cjs <baseUrl> <outDir> <label> [peekRuns]
// Both panes of a split tab are scrolled up to their middle (not at the end). Then: the window gets
// narrower and wider, a third pane joins the tab (split) and is closed again (neighbour closed),
// and the peek panel opens `peekRuns` times. The measure is the reader's line: the character at
// the top of each log (row key + character offset), found again after the step; the deviation is
// in lines (≤ 1 passes). Writes <outDir>/scroll-<label>.json; exits 1 when one check fails.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const [base = 'http://localhost:5682', out = 'docs/nachweise/folge-themen-scroll/scroll', label = 'run', peekArg = '20'] =
  process.argv.slice(2);
const PEEK_RUNS = Number(peekArg);
const LEFT = '18191bfa'; // Changelog draft: long transcript
const RIGHT = 'd5637067'; // Release 4.2 orchestrator
const pane = (page, id) => page.locator(`[data-chat-pane][data-agent-pane="${id}"]`);
const settle = (page, ms = 1200) => page.waitForTimeout(ms);
const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(JSON.stringify({ id, ok: !!ok, detail }));
};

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
  await page.getByText('Pricing page copy').first().dblclick();
  await settle(page, 800);
  await page.locator('[data-tab-id="t1"]').click();
  await pane(page, LEFT).waitFor({ timeout: 20_000 });
  await pane(page, RIGHT).waitFor({ timeout: 20_000 });
  await settle(page, 1500);
}

/** Scrolls a pane's log up to about its middle with the wheel (a reader's scroll) */
async function scrollUp(page, id) {
  const log = pane(page, id).locator('[role=log]').filter({ visible: true }).first();
  const box = await log.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 20; i++) {
    const at = await log.evaluate((el) => ({ top: el.scrollTop, max: el.scrollHeight - el.clientHeight }));
    if (at.max - at.top > at.max / 2 || at.top < 300) break;
    await page.mouse.wheel(0, -250);
    await page.waitForTimeout(80);
  }
  // the wheel has landed (useFollowLog waits for it)
  await settle(page, 800);
}

/** The reader's line of each pane: the character at the top of its log, and where it is now */
const place = (page, ids) =>
  page.evaluate((ids) => {
    const out = {};
    for (const id of ids) {
      const log = [...document.querySelectorAll(`[data-chat-pane][data-agent-pane="${id}"] [role=log]`)].find((l) => l.clientHeight > 0);
      if (!log || !log.clientHeight) {
        out[id] = null;
        continue;
      }
      const r = log.getBoundingClientRect();
      let hit = null;
      for (let y = r.top + 2; y < r.top + 120 && !hit; y += 3)
        for (const x of [r.left + 30, r.left + r.width / 2, r.right - 60]) {
          const c = document.caretRangeFromPoint(x, y);
          const row = c?.startContainer?.parentElement?.closest('[data-chat-key]');
          if (c && c.startContainer.nodeType === 3 && row && log.contains(row)) {
            hit = { c, row };
            break;
          }
        }
      if (!hit) {
        out[id] = { key: null, scrollTop: log.scrollTop, max: log.scrollHeight - log.clientHeight };
        continue;
      }
      // character offset of the hit inside its row's text
      const walker = document.createTreeWalker(hit.row, NodeFilter.SHOW_TEXT);
      let off = 0;
      for (let n = walker.nextNode(); n && n !== hit.c.startContainer; n = walker.nextNode()) off += n.length;
      off += hit.c.startOffset;
      const range = document.createRange();
      range.setStart(hit.c.startContainer, hit.c.startOffset);
      range.setEnd(hit.c.startContainer, Math.min(hit.c.startOffset + 1, hit.c.startContainer.length));
      const rect = range.getBoundingClientRect();
      const lh = parseFloat(window.getComputedStyle(hit.c.startContainer.parentElement).lineHeight) || 20;
      out[id] = {
        key: hit.row.getAttribute('data-chat-key'),
        off,
        dy: rect.top - r.top,
        lh,
        text: hit.row.textContent.slice(Math.max(0, off - 10), off + 30),
        scrollTop: Math.round(log.scrollTop),
        max: Math.round(log.scrollHeight - log.clientHeight),
      };
    }
    return out;
  }, ids);

/** Where the character of `was` is now (px from the log's top), null: gone */
const whereNow = (page, id, was) =>
  page.evaluate(
    ({ id, was }) => {
      const log = [...document.querySelectorAll(`[data-chat-pane][data-agent-pane="${id}"] [role=log]`)].find((l) => l.clientHeight > 0);
      const row = log?.querySelector(`[data-chat-key="${CSS.escape(was.key)}"]`);
      if (!row) return null;
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      let left = was.off;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (left <= n.length) {
          const range = document.createRange();
          const at = Math.min(left, Math.max(0, n.length - 1));
          range.setStart(n, at);
          range.setEnd(n, Math.min(at + 1, n.length));
          const rect = range.getBoundingClientRect();
          return { dy: rect.top - log.getBoundingClientRect().top, scrollTop: Math.round(log.scrollTop), max: Math.round(log.scrollHeight - log.clientHeight) };
        }
        left -= n.length;
      }
      return null;
    },
    { id, was }
  );

/** Each pane's line before vs after: deviation in lines */
async function compare(page, before) {
  const per = {};
  for (const [id, was] of Object.entries(before)) {
    if (!was?.key) {
      per[id] = { ok: false, why: 'no line measured before', was };
      continue;
    }
    const now = await whereNow(page, id, was);
    const lines = now ? Math.abs(now.dy - was.dy) / was.lh : null;
    per[id] = { ok: lines !== null && lines <= 1, lines: lines === null ? null : +lines.toFixed(2), was: { dy: Math.round(was.dy), scrollTop: was.scrollTop, max: was.max, text: was.text }, now };
  }
  return per;
}

async function step(page, id, ids, run, ms = 1800) {
  const before = await place(page, ids);
  await run();
  await settle(page, ms);
  const per = await compare(page, before);
  check(id, Object.values(per).every((p) => p.ok), per);
  return per;
}

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const context = await browser.newContext({ viewport: { width: 1600, height: 860 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await openSplit(page);
  // the orchestrator pane in its main chat (the long one)
  // the pane opens its waiting question's thread by itself; a narrow pane keeps its threads in
  // the header's thread menu
  const main = pane(page, RIGHT)
    .locator('[data-thread-row="main"], [role=tab]')
    .filter({ hasText: /^Main/ })
    .filter({ visible: true });
  if (await main.count()) await main.first().click();
  else {
    await pane(page, RIGHT).getByRole('button', { name: /^All threads/ }).first().click();
    await settle(page, 500);
    await page
      .getByRole('menuitem', { name: /^Main/ })
      .or(page.getByRole('button', { name: /^Main/ }))
      .filter({ visible: true })
      .first()
      .click();
  }
  await settle(page, 800);
  for (const id of [LEFT, RIGHT]) await scrollUp(page, id);
  const start = await place(page, [LEFT, RIGHT]);
  check(
    'setup: both panes scrolled up, not at the end',
    Object.values(start).every((p) => p?.key && p.max - p.scrollTop > 200),
    start
  );
  await page.screenshot({ path: path.join(out, `${label}-start.png`) });
  const ids = [LEFT, RIGHT];

  await step(page, 'width: narrower (1600 → 1150)', ids, () => page.setViewportSize({ width: 1150, height: 860 }));
  await page.screenshot({ path: path.join(out, `${label}-narrow.png`) });
  await step(page, 'width: wider (1150 → 1600)', ids, () => page.setViewportSize({ width: 1600, height: 860 }));
  await step(page, 'width: a little (1600 → 1480)', ids, () => page.setViewportSize({ width: 1480, height: 860 }));
  await page.setViewportSize({ width: 1600, height: 860 });
  await settle(page);

  // split: the third agent joins the split tab, a pane beside the two
  await step(page, 'split: a third pane joins the tab', ids, async () => {
    await page.locator('[data-tab-id="t2"]').click();
    await page.locator('[data-tab-id="t2"]').hover();
    await page.getByRole('button', { name: 'Split Pricing page copy right' }).click();
  }, 2500);
  await page.screenshot({ path: path.join(out, `${label}-split.png`) });
  await step(page, 'close: the neighbour pane closes', ids, () =>
    page.getByRole('button', { name: 'Close Pricing page copy' }).filter({ visible: true }).first().click()
  , 2500);
  await page.screenshot({ path: path.join(out, `${label}-closed.png`) });

  // peek: opening the panel narrows the workspace; the place must not jump (known: +100 px, 1 in 10)
  const peeks = [];
  for (let i = 0; i < PEEK_RUNS; i++) {
    if (!(await page.getByRole('button', { name: 'Peek' }).count())) await page.keyboard.press('Meta+b');
    const before = await place(page, ids);
    await page.getByRole('button', { name: 'Peek' }).nth(4).click();
    await settle(page, 1500);
    const per = await compare(page, before);
    await page.getByTitle('Close (Esc / Space)').filter({ visible: true }).first().click();
    await settle(page, 1200);
    peeks.push({ run: i + 1, ok: Object.values(per).every((p) => p.ok), per });
  }
  if (PEEK_RUNS) {
    const good = peeks.filter((p) => p.ok).length;
    check(`peek: place stays on open (${good}/${PEEK_RUNS})`, good === PEEK_RUNS, peeks.filter((p) => !p.ok));
  }
  check('no page errors', errors.length === 0, errors);
  await browser.close();
  fs.writeFileSync(path.join(out, `scroll-${label}.json`), JSON.stringify({ results, peeks }, null, 2));
  process.exit(results.every((r) => r.ok) ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
