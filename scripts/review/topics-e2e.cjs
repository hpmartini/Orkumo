// End-to-end check of the topic layer (docs/specs/threads-themen.md) against the isolated
// instance of topics-instance.sh on the fixture of topics-fixture.sh (synthetic data only).
// Messages go through the real composer and send route into the fake orchestrator's PTY, which
// writes its transcript; the server judges them with the stub topic model.
// Usage: NODE_PATH=<dir with playwright> node scripts/review/topics-e2e.cjs <baseUrl> <apiUrl> <outDir> <fixtureDir>
// Prints one JSON line per check; exits 1 when one fails.
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const [
  base = 'http://localhost:5672',
  api = 'http://127.0.0.1:3672',
  out = 'docs/nachweise/threads-themen',
  FX = '/Users/Shared/orkumo-demo/thrd-topics',
] = process.argv.slice(2);
const SESSION = 'd0c0ffee';
fs.mkdirSync(out, { recursive: true });
const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(JSON.stringify({ id, ok: !!ok, detail }));
};
let frame = 0;
const frames = path.join(out, 'frames');
fs.mkdirSync(frames, { recursive: true });
const shot = async (page, name) => {
  await page.screenshot({ path: path.join(out, name) });
  fs.copyFileSync(path.join(out, name), path.join(frames, `${String(frame++).padStart(3, '0')}.png`));
};

/** The server's routing: user messages per thread ('main' for none) */
async function counts() {
  const r = await fetch(`${api}/api/orchestrator/threads/entries?session=${SESSION}`);
  const body = await r.json();
  const byId = new Map(body.threads.map((t) => [t.id, t]));
  const per = {};
  for (const e of body.entries.filter((x) => x.kind === 'user')) {
    const t = e.thread ? byId.get(e.thread) : null;
    const name = t ? t.slug || t.name.task : 'main';
    per[name] = (per[name] ?? 0) + 1;
  }
  const total = Object.values(per).reduce((a, b) => a + b, 0);
  return { per, total, threads: body.threads, topics: body.topics };
}
const threadBySlug = async (slug) => (await counts()).threads.find((t) => t.slug === slug);

async function until(fn, ms = 20_000, step = 250) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() > end) return null;
    await new Promise((r) => setTimeout(r, step));
  }
}

async function openOrchestrator(page) {
  await page.goto(`${base}/agents`);
  const row = page.getByText('Demo orchestrator').first();
  await row.waitFor({ timeout: 20_000 });
  await row.dblclick();
  await page.locator('[data-chat-pane]:visible').first().waitFor({ timeout: 15_000 });
  await page.locator('[data-thread-panel="main"]').waitFor({ state: 'attached', timeout: 15_000 });
  await page.waitForTimeout(1000);
}
const composer = (page) => page.locator('[data-chat-pane]:visible textarea').first();
async function send(page, text) {
  await composer(page).fill(text);
  await page.locator('[data-chat-pane]:visible').getByRole('button', { name: 'Send' }).click();
}
/** The tab the pane shows: 'main' or a thread id */
const visibleTab = (page) =>
  page.evaluate(() => {
    const vis = [...document.querySelectorAll('[data-thread-panel]')].filter(
      (e) => e.offsetParent !== null
    );
    return vis.map((e) => e.getAttribute('data-thread-panel')).join(',');
  });
async function openThread(page, id) {
  await page.locator(`[data-thread-row="${id}"]`).first().click();
  await page.locator(`[data-thread-panel="${id}"]`).waitFor({ timeout: 10_000 });
  await page.waitForTimeout(500);
}
async function openMain(page) {
  await page.locator('[data-thread-row="main"], [data-thread-tab="main"]').first().click();
  await page.waitForTimeout(400);
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));

  // AC-9 empty: no threads yet
  await openOrchestrator(page);
  const c0 = await counts();
  check('AC-9 empty state', c0.threads.length === 0, c0.per);
  await shot(page, 'ac9-empty.png');

  // AC-1: three topics through the real composer; a new topic opens a new thread
  await send(page, 'Please draft the newsletter for January');
  const pending = await until(async () =>
    (await page.locator('[data-topic-status="pending"]').count()) > 0 ? true : null
  , 8000, 100);
  check('AC-9 loading state (chip "Assigning topic…")', pending, null);
  if (pending) await shot(page, 'ac9-loading.png');
  const news = await until(() => threadBySlug('newsletter'));
  await shot(page, 'ac1-first-topic.png');

  // AC-8: while a message is judged and moved, the visible tab, the draft and the caret stay
  await send(page, 'Plan the team offsite in March');
  const draft = 'Half-written draft, caret stays here';
  await composer(page).fill(draft);
  await composer(page).evaluate((el) => el.setSelectionRange(10, 10));
  const tabBefore = await visibleTab(page);
  const off = await until(() => threadBySlug('team-offsite'));
  await page.waitForTimeout(2500); // a poll after the move
  const ac8 = await composer(page).evaluate((el) => ({
    value: el.value,
    caret: el.selectionStart,
    focused: document.activeElement === el,
  }));
  const tabAfter = await visibleTab(page);
  check(
    'AC-8 tab, draft, caret and focus stay',
    !!off && tabBefore === tabAfter && ac8.value === draft && ac8.caret === 10 && ac8.focused,
    { tabBefore, tabAfter, ...ac8 }
  );
  await composer(page).fill('');

  await send(page, 'Write the onboarding guide for new hires');
  const onb = await until(() => threadBySlug('onboarding-guide'));
  // a message on a known topic lands in that thread, no new thread
  await send(page, 'For the newsletter: add the product update section');
  const c1 = await until(async () => {
    const c = await counts();
    return c.per.newsletter === 2 ? c : null;
  });
  check(
    'AC-1 three topics, three threads; known topic joins its thread',
    !!news && !!off && !!onb && c1 && c1.threads.length === 3 && c1.per['team-offsite'] === 1,
    c1?.per
  );
  await page.waitForTimeout(2500);
  await shot(page, 'ac1-three-threads.png');

  // AC-7 failure: the model fails, the message stays where it is and says so
  await send(page, 'model-down: check the backup drill');
  const unassigned = await until(async () =>
    (await page.locator('[data-topic-status="unassigned"]').count()) > 0 ? true : null
  );
  const c2 = await counts();
  check('AC-7 model failure: stays in main, "Not assigned"', unassigned && c2.per.main === 2, c2.per);
  await shot(page, 'ac7-unassigned.png');

  // AC-3: a second topic in a thread → split suggestion → one click splits, one click undoes
  await openThread(page, news.id);
  await send(page, 'Also book the venue for the offsite');
  const split = await until(async () =>
    (await page.locator(`[data-topic-suggestions="${news.id}"] [data-topic-suggestion="split"]`).count()) > 0 ? true : null
  );
  const beforeSplit = await counts();
  await shot(page, 'ac3-split-suggestion.png');
  await page.locator(`[data-topic-suggestions="${news.id}"] [data-topic-apply]`).first().click();
  const afterSplit = await until(async () => {
    const c = await counts();
    return c.per['team-offsite'] === beforeSplit.per['team-offsite'] + 1 ? c : null;
  });
  await page.waitForTimeout(500);
  await shot(page, 'ac3-split-done.png');
  check(
    'AC-3 split: one click, nothing lost',
    split && afterSplit && afterSplit.total === beforeSplit.total &&
      afterSplit.per.newsletter === beforeSplit.per.newsletter - 1 &&
      (await visibleTab(page)) === news.id,
    { before: beforeSplit.per, after: afterSplit?.per }
  );
  await page.locator('[data-topic-undo]').click();
  const undoneSplit = await until(async () => {
    const c = await counts();
    return c.per.newsletter === beforeSplit.per.newsletter ? c : null;
  });
  check('AC-3 split undo: one click, counts as before', undoneSplit && undoneSplit.total === beforeSplit.total, undoneSplit?.per);
  await shot(page, 'ac3-split-undone.png');

  // AC-2: correct one message with one click (other topic), visible at once, kept over a reload
  const key = await page
    .locator(`[data-thread-panel="${news.id}"] [data-topic-chip]`)
    .first()
    .getAttribute('data-topic-chip');
  await page.locator(`[data-topic-chip="${key}"] button[aria-haspopup="menu"]`).click();
  await shot(page, 'ac2-menu.png');
  await page.locator(`[role="menu"] [data-topic-target="${onb.id}"]`).click();
  const moved = await until(async () =>
    (await page.locator(`[data-thread-panel="${news.id}"] [data-topic-chip="${key}"]`).count()) === 0 ? true : null
  , 5000, 100);
  const c3 = await counts();
  await shot(page, 'ac2-moved.png');
  await page.reload();
  await openOrchestrator(page);
  await openThread(page, onb.id);
  const kept = (await page.locator(`[data-thread-panel="${onb.id}"] [data-topic-chip="${key}"]`).count()) === 1;
  check('AC-2 correction visible at once and kept over reload', moved && kept && c3.per['onboarding-guide'] === 2, c3.per);
  await shot(page, 'ac2-after-reload.png');
  // correction to a new topic by name
  await page.locator(`[data-topic-chip="${key}"] button[aria-haspopup="menu"]`).click();
  await page.locator('[role="menu"] [data-topic-new]').click();
  await page.keyboard.type('Mailing list');
  await page.keyboard.press('Enter');
  const mailing = await until(() => threadBySlug('mailing-list'));
  check('AC-2 correction to a new topic opens its thread', !!mailing, mailing?.name);

  // AC-4: two threads on the same topic → merge suggestion → one click merges, one click undoes
  await openThread(page, mailing.id);
  // most of the thread on the newsletter (2 of 3): merge; 1 of 2 would only be a split
  await send(page, 'Newsletter footer links need the new address');
  await until(async () => ((await counts()).per['mailing-list'] === 2 ? true : null));
  await send(page, 'Newsletter: the unsubscribe link is broken');
  const merge = await until(async () =>
    (await page.locator(`[data-topic-suggestions="${mailing.id}"] [data-topic-suggestion="merge"]`).count()) > 0 ? true : null
  );
  const beforeMerge = await counts();
  await shot(page, 'ac4-merge-suggestion.png');
  if (merge) await page.locator(`[data-topic-suggestions="${mailing.id}"] [data-topic-apply]`).first().click();
  const afterMerge = await until(async () => {
    const c = await counts();
    return !c.per['mailing-list'] && c.total === beforeMerge.total ? c : null;
  });
  await page.waitForTimeout(500);
  await shot(page, 'ac4-merged.png');
  check('AC-4 merge: one click, nothing lost', merge && afterMerge, { before: beforeMerge.per, after: afterMerge?.per });
  if (await page.locator('[data-topic-undo]').count()) await page.locator('[data-topic-undo]').click();
  const undoneMerge = await until(async () => {
    const c = await counts();
    return c.per['mailing-list'] === beforeMerge.per['mailing-list'] && c.total === beforeMerge.total ? c : null;
  });
  check('AC-4 merge undo: one click, counts as before', !!undoneMerge, undoneMerge?.per);

  // AC-6: a Postfach message with --thema X appears in thread X (real `mw postfach send`, test DB)
  execFileSync('mw', ['postfach', 'send', '--an', SESSION, '--typ', 'STATUS', '--thema', 'release-notes-2027', '--von', 'demo-worker'], {
    input: 'Release notes draft is ready for review (demo).',
    env: { PATH: process.env.PATH, HOME: path.join(FX, 'home'), POSTFACH_DB: path.join(FX, 'postfach.db') },
  });
  const rn = await until(() => threadBySlug('release-notes-2027'));
  if (rn) {
    await until(async () => ((await page.locator(`[data-thread-row="${rn.id}"]`).count()) > 0 ? true : null));
    await openThread(page, rn.id);
  }
  const mailCard = rn && (await page.locator(`[data-topic-mail="release-notes-2027"] [data-topic-mail-item]`).count()) === 1;
  const handoff = rn && (await page.locator('[data-topic-mail="release-notes-2027"]').textContent()).includes('Handoff file');
  check('AC-6 Postfach --thema = thread id = handoff name', rn && rn.slug === 'release-notes-2027' && mailCard && handoff && rn.handoff?.endsWith('release-notes-2027.md'), rn && { slug: rn.slug, handoff: rn.handoff, mail: rn.mail?.length });
  await shot(page, 'ac6-postfach-thread.png');

  // AC-9 error state: a refused topic step says why, the view stays
  await openThread(page, news.id);
  await page.route('**/api/orchestrator/threads/assign', (r) =>
    r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'server busy (demo)' }) })
  );
  const anyKey = await page.locator(`[data-thread-panel="${news.id}"] [data-topic-chip]`).first().getAttribute('data-topic-chip');
  await page.locator(`[data-topic-chip="${anyKey}"] button[aria-haspopup="menu"]`).click();
  await page.locator('[role="menu"] [role="menuitem"]').first().click();
  const alert = await until(async () => {
    const t = await page.locator(`[data-topic-chip="${anyKey}"] [role="alert"]`).textContent();
    return t && t.includes('server busy') ? t : null;
  }, 5000, 100);
  check('AC-9 error state shown at the chip', !!alert, alert);
  await shot(page, 'ac9-error.png');
  await page.unroute('**/api/orchestrator/threads/assign');

  // the 503 above is the provoked error; everything else must be clean
  const other = errors.filter((e) => !/503/.test(e));
  check('AC-9 console clean', other.length === 0, other);
  const stub = fs.readFileSync(path.join(FX, 'stub.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  check(
    'AC-7 every model call: haiku, no API key, no Postfach identity, no tools',
    stub.length > 0 && stub.every((c) => c.model === 'haiku' && c.apiKey === 'unset' && !c.postfach && c.tools === ''),
    { calls: stub.length }
  );
  await browser.close();
  fs.writeFileSync(path.join(out, 'e2e-results.json'), JSON.stringify(results, null, 2));
  process.exit(results.every((r) => r.ok) ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
