// End-to-end check that threads only come from Hape's hand, against an instance of
// auto-threads-instance.sh on a fixture of auto-threads-fixture.mjs. Messages go through the real
// composer into the fake orchestrator's PTY, which writes its transcript.
// Usage: NODE_PATH=<dir with playwright> node scripts/review/auto-threads-e2e.cjs <baseUrl> <apiUrl>
//   <outDir> <fixtureDir> <owner> <expected text in the main chat>... [--no-writes]
// --no-writes: only reads (AC-3 on a copy of a real thread file). Prints one JSON line per check;
// exits 1 when one fails.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const readOnly = args.includes('--no-writes');
const [base, api, out, FX, OWNER, ...expected] = args.filter((a) => a !== '--no-writes');
fs.mkdirSync(out, { recursive: true });
const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(JSON.stringify({ id, ok: !!ok, detail }));
};
const shot = (page, name) => page.screenshot({ path: path.join(out, name) });
const listed = async () =>
  (await fetch(`${api}/api/orchestrator/threads/entries?session=${OWNER}`)).json();
const modelCalls = () =>
  fs.existsSync(path.join(FX, 'stub.log'))
    ? fs.readFileSync(path.join(FX, 'stub.log'), 'utf8').split('\n').filter(Boolean).length
    : 0;
async function until(fn, ms = 20_000, step = 250) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() > end) return null;
    await new Promise((r) => setTimeout(r, step));
  }
}
const pane = (page) => page.locator('[data-chat-pane]:visible').first();
const mainPanel = (page) => pane(page).locator('[data-thread-panel="main"]');
const TOPIC_UI =
  '[data-topic-chip],[data-topic-status],[data-topic-suggestion],[data-topic-suggestions],[data-topic-mail],[data-topic-step]';

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  // failed requests are logged with their path below, so the browser's generic line is skipped
  page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  // the fixture's gh stub has no project board, so the board's request fails by design
  page.on('response', (r) => {
    const where = new URL(r.url()).pathname;
    if (r.status() >= 400 && !where.startsWith('/api/board/')) errors.push(`${r.status()} ${where}`);
  });

  await page.goto(`${base}/agents`);
  const row = page.getByText('Demo orchestrator').first();
  await row.waitFor({ timeout: 30_000 });
  await row.dblclick();
  await mainPanel(page).waitFor({ state: 'attached', timeout: 20_000 });
  await page.waitForTimeout(2500);

  // AC-3: the answers an earlier version moved into a topic thread show in the main chat
  for (const [i, text] of expected.entries()) {
    const hit = mainPanel(page).getByText(text, { exact: false }).first();
    const seen = await until(async () => ((await hit.count()) ? hit : null), 15_000);
    if (seen) await seen.scrollIntoViewIfNeeded();
    // the log lays out again after a jump (long answers); shoot once it settled
    await page.waitForTimeout(1000);
    check(`AC-3 in the main chat: "${text}"`, seen && (await seen.isVisible()), null);
    await shot(page, `ac3-main-${i + 1}.png`);
  }
  const routed = await listed();
  const shownIds = new Set(routed.threads.map((t) => t.id));
  check(
    'invariant: every message is in the main chat or a listed thread',
    routed.entries.every((e) => e.thread === null || shownIds.has(e.thread)),
    { entries: routed.entries.length, threads: routed.threads.length }
  );
  check('AC-1 no topic chips, suggestions or Postfach cards', (await page.locator(TOPIC_UI).count()) === 0, null);

  if (!readOnly) {
    // AC-4: a new message and its answer stay in the main chat; no thread opens, no model call
    const before = routed.threads.length;
    await pane(page).locator('textarea[aria-label="Message"]').fill('Plan the newsletter for the customers');
    await pane(page).locator('textarea[aria-label="Message"]').press('Meta+Enter');
    const answered = await until(async () =>
      (await mainPanel(page).getByText('Noted (demo answer): Plan the newsletter').count()) ? true : null
    );
    await page.waitForTimeout(5000);
    const after = await listed();
    const own = after.entries.filter((e) => /newsletter/i.test(e.text ?? '') || e.kind === 'answer').slice(-2);
    check(
      'AC-4 new message and answer in the main chat, no new thread, no model call',
      answered && after.threads.length === before && own.every((e) => e.thread === null) && modelCalls() === 0,
      { before, after: after.threads.length, modelCalls: modelCalls(), own: own.map((e) => e.thread) }
    );
    await shot(page, 'ac4-main-new-message.png');

    // AC-2: a thread made by hand (New thread → Thread without a task → first message)
    await pane(page).getByRole('button', { name: 'New thread' }).click();
    await page.getByRole('menuitem', { name: /Thread without a task/ }).click();
    await page.waitForTimeout(800);
    // the new thread is selected: the composer now sends to it ("To: <thread>")
    const box = pane(page).locator('textarea[aria-label="Message"]');
    await box.fill('Release checklist for Friday');
    await box.press('Meta+Enter');
    const made = await until(async () => {
      const l = await listed();
      const t = l.threads.find((x) => x.createdBy === 'user');
      const msg = t && l.entries.find((e) => e.kind === 'user' && e.thread === t.id);
      return msg ? { thread: t, l } : null;
    });
    const threadPanel = made && pane(page).locator(`[data-thread-panel="${made.thread.id}"]`);
    const shown =
      made &&
      (await until(async () =>
        (await threadPanel.getByText('Release checklist for Friday').count()) ? true : null
      ));
    check(
      'AC-2 manual thread: created by the user, message in it, shown in its panel',
      made && shown && made.l.threads.length === before + 1,
      made ? { id: made.thread.id, name: made.thread.name, threads: made.l.threads.length } : null
    );
    await shot(page, 'ac2-manual-thread.png');
    const notInMain = !(await mainPanel(page).getByText('Release checklist for Friday').count());
    check('AC-2 the thread message is not in the main chat', notInMain, null);
  }

  check('no page errors', errors.length === 0, errors.slice(0, 5));
  fs.writeFileSync(path.join(out, 'e2e-results.json'), JSON.stringify(results, null, 2));
  await browser.close();
  process.exit(results.every((r) => r.ok) ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
