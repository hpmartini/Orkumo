/* global document -- read inside page.evaluate, which runs in the browser */
// End-to-end check of the topic follow-up (contract 2026-12-10-orkumo-folge-themen-scroll, AC-1 to
// AC-4) against the isolated instance of topics-instance.sh on a fresh topics-fixture.sh fixture
// (synthetic data only). Messages go through the real composer into the fake orchestrator's PTY;
// Postfach rows through the real `mw postfach send` into the fixture's test DB.
// Usage: NODE_PATH=<dir with playwright> node scripts/review/folge-themen-e2e.cjs <baseUrl> <apiUrl> <outDir> <fixtureDir>
// Prints one JSON line per check; exits 1 when one fails.
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const [
  base = 'http://localhost:5673',
  api = 'http://127.0.0.1:3673',
  out = 'docs/nachweise/folge-themen-scroll/themen',
  FX = '/Users/Shared/orkumo-demo/folge-themen',
] = process.argv.slice(2);
const SESSION = 'd0c0ffee';
fs.mkdirSync(out, { recursive: true });
const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(JSON.stringify({ id, ok: !!ok, detail }));
};
const shot = (page, name) => page.screenshot({ path: path.join(out, name) });

async function list() {
  const r = await fetch(`${api}/api/orchestrator/threads/entries?session=${SESSION}`);
  return r.json();
}
/** User messages per thread slug ('main' for none) */
async function counts() {
  const body = await list();
  const byId = new Map(body.threads.map((t) => [t.id, t]));
  const per = {};
  for (const e of body.entries.filter((x) => x.kind === 'user')) {
    const t = e.thread ? byId.get(e.thread) : null;
    const name = t ? t.slug || t.name.task : 'main';
    per[name] = (per[name] ?? 0) + 1;
  }
  return { per, total: Object.values(per).reduce((a, b) => a + b, 0), threads: body.threads };
}
const bySlug = async (slug) => (await counts()).threads.find((t) => t.slug === slug);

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
async function openThread(page, id) {
  await page.locator(`[data-thread-row="${id}"]`).first().click();
  await page.locator(`[data-thread-panel="${id}"]`).waitFor({ timeout: 10_000 });
  await page.waitForTimeout(500);
}
/** The list group ('waiting', 'active', 'done', 'closed') a thread's row is in, null: none */
const groupOf = (page, id) =>
  page.evaluate((id) => {
    const row = document.querySelector(`[data-thread-group] [data-thread-row="${id}"]`);
    return row?.closest('[data-thread-group]')?.getAttribute('data-thread-group') ?? null;
  }, id);
function postfach(thema, text) {
  execFileSync(
    'mw',
    [
      'postfach',
      'send',
      '--an',
      SESSION,
      '--typ',
      'AUFTRAG',
      '--thema',
      thema,
      '--von',
      'demo-worker',
    ],
    {
      input: text,
      // only the fixture's test DB and HOME: never the real Postfach of the calling shell
      env: {
        PATH: process.env.PATH,
        HOME: path.join(FX, 'home'),
        POSTFACH_DB: path.join(FX, 'postfach.db'),
      },
    }
  );
}
const chipText = (page, panel, key) =>
  page.locator(`[data-thread-panel="${panel}"] [data-topic-chip="${key}"]`).first().textContent();
const suggestion = (page, thread, kind) =>
  page.locator(`[data-topic-suggestions="${thread}"] [data-topic-suggestion="${kind}"]`);

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await openOrchestrator(page);

  // AC-1: a thread the topic layer opens shows among the active ones, not under "Done"; once
  // opened it takes its real status. Both origins: the model's verdict and a Postfach row
  await send(page, 'Please draft the newsletter for January');
  const news = await until(() => bySlug('newsletter'));
  postfach('release-notes-2027', 'Release notes for 2027, please (demo).');
  const rn = await until(() => bySlug('release-notes-2027'));
  // a few polls after the answer: the list is settled
  await page.waitForTimeout(5000);
  const g = {
    model: news && (await until(() => groupOf(page, news.id), 8000)),
    postfach: rn && (await until(() => groupOf(page, rn.id), 8000)),
  };
  await shot(page, 'ac1-new-threads-active.png');
  check(
    'AC-1 new topic threads are active, not done',
    g.model === 'active' && g.postfach === 'active',
    g
  );
  await openThread(page, rn.id);
  await page.locator('[data-thread-row="main"]').first().click();
  const seen = await until(
    async () => ((await groupOf(page, rn.id)) === 'done' ? 'done' : null),
    8000
  );
  check('AC-1 opened once: its real status', seen === 'done', { after: seen });

  // AC-2: Postfach topics in other spellings land in the existing thread (no second thread)
  postfach('Newsletter', 'Newsletter: add the product update (demo).');
  postfach('RELEASE Notes 2027', 'Second note on the release notes (demo).');
  await page.waitForTimeout(3000);
  const afterMail = await counts();
  const keys = afterMail.threads.map((t) => t.slug).filter(Boolean);
  const nlMail = afterMail.threads.find((t) => t.id === news.id)?.mail?.length ?? 0;
  const rnMail = afterMail.threads.find((t) => t.id === rn.id)?.mail?.length ?? 0;
  await openThread(page, news.id);
  // the pane's next poll brings the mail card
  const card = await until(async () => {
    const n = await page.locator(`[data-topic-mail="newsletter"] [data-topic-mail-item]`).count();
    return n > 0 ? n : null;
  }, 10_000);
  await shot(page, 'ac2-postfach-in-existing-thread.png');
  check(
    'AC-2 Postfach --thema in another spelling joins the existing thread',
    keys.length === 2 && nlMail === 1 && rnMail === 2 && card === 1,
    { slugs: keys, newsletterMail: nlMail, releaseMail: rnMail, card }
  );
  // the other way round: a Postfach topic first, the user's correction by name spelled otherwise
  postfach('Größe Tabelle', 'Size chart for the shop (demo).');
  const size = await until(() => bySlug('Größe Tabelle'));
  await page.locator('[data-thread-row="main"]').first().click();
  await page.waitForTimeout(500);
  // a main-chat message the model leaves where it is (no topic), then the user names its topic
  await send(page, 'Check the backup drill schedule');
  const mainKey = await until(
    () =>
      page
        .locator('[data-thread-panel="main"] [data-topic-chip][data-topic-status="kept"]')
        .first()
        .getAttribute('data-topic-chip', { timeout: 500 }),
    15_000
  );
  if (mainKey) {
    await page.locator(`[data-topic-chip="${mainKey}"] button[aria-haspopup="menu"]`).click();
    await page.locator('[role="menu"] [data-topic-new]').click();
    await page.keyboard.type('größe  TABELLE');
    await page.keyboard.press('Enter');
  }
  await page.waitForTimeout(2500);
  const afterName = await counts();
  const sizeThreads = afterName.threads.filter((t) =>
    /gr(ö|oe)(ss|ß)e.?tabelle/i.test(t.slug ?? '')
  );
  check(
    'AC-2 a correction spelled otherwise joins the Postfach thread',
    !!size && !!mainKey && sizeThreads.length === 1 && afterName.per['Größe Tabelle'] === 1,
    { slugs: sizeThreads.map((t) => t.slug), per: afterName.per }
  );

  // AC-3 (split): a second topic in a thread → split → undo → the split is offered again
  await openThread(page, news.id);
  await send(page, 'Also book the venue for the offsite');
  const split = await until(async () =>
    (await suggestion(page, news.id, 'split').count()) > 0 ? true : null
  );
  if (split)
    await page.locator(`[data-topic-suggestions="${news.id}"] [data-topic-apply]`).first().click();
  const off = await until(() => bySlug('team-offsite'));
  await until(
    async () => ((await page.locator('[data-topic-undo]').count()) > 0 ? true : null),
    5000
  );
  await page.locator('[data-topic-undo]').click();
  const again = await until(
    async () => ((await suggestion(page, news.id, 'split').count()) > 0 ? true : null),
    8000
  );
  await shot(page, 'ac3-split-offered-again.png');
  check('AC-3 after undo of a split it is offered again', !!split && !!off && !!again, {
    split,
    again,
  });
  // leave it: dismiss keeps it away (explicit word)
  if (again)
    await page
      .locator(`[data-topic-suggestions="${news.id}"] [data-topic-dismiss]`)
      .first()
      .click();

  // AC-4 + AC-3 (merge): a second thread on the newsletter → merge; moved chips name the target;
  // undo → the merge is offered again and the chips name their own thread again
  const nKey = await page
    .locator(`[data-thread-panel="${news.id}"] [data-topic-chip]`)
    .first()
    .getAttribute('data-topic-chip');
  await page.locator(`[data-topic-chip="${nKey}"] button[aria-haspopup="menu"]`).click();
  await page.locator('[role="menu"] [data-topic-new]').click();
  await page.keyboard.type('Mailing list');
  await page.keyboard.press('Enter');
  const mailing = await until(() => bySlug('mailing-list'));
  await openThread(page, mailing.id);
  await send(page, 'Newsletter footer links need the new address');
  await until(async () => ((await counts()).per['mailing-list'] === 2 ? true : null));
  await send(page, 'Newsletter: the unsubscribe link is broken');
  const merge = await until(async () =>
    (await suggestion(page, mailing.id, 'merge').count()) > 0 ? true : null
  );
  const movedKeys = (await list()).entries
    .filter((e) => e.kind === 'user' && e.thread === mailing.id)
    .map((e) => e.key);
  if (merge)
    await page
      .locator(`[data-topic-suggestions="${mailing.id}"] [data-topic-apply]`)
      .first()
      .click();
  await until(async () => (!(await counts()).per['mailing-list'] ? true : null));
  await openThread(page, news.id);
  await page.waitForTimeout(2500);
  const target = news.name.task;
  const chips = [];
  for (const k of movedKeys) chips.push(await chipText(page, news.id, k).catch(() => null));
  await shot(page, 'ac4-chips-name-target.png');
  check(
    'AC-4 after a merge the moved messages name the target thread',
    !!merge &&
      movedKeys.length === 3 &&
      chips.every((c) => c && c.includes(target) && !c.includes('Mailing list')),
    { target, chips }
  );
  await page.locator('[data-topic-undo]').click();
  await until(async () => ((await counts()).per['mailing-list'] === 3 ? true : null));
  await openThread(page, mailing.id);
  const mergeAgain = await until(
    async () => ((await suggestion(page, mailing.id, 'merge').count()) > 0 ? true : null),
    8000
  );
  const back = [];
  for (const k of movedKeys) back.push(await chipText(page, mailing.id, k).catch(() => null));
  await shot(page, 'ac3-merge-offered-again.png');
  check('AC-3 after undo of a merge it is offered again', !!mergeAgain, null);
  check(
    'AC-4 after undo the chips name their own thread again',
    // own thread again: the chip names it, or (the model's verdict restored) still suggests the target
    back.every((c) => c && (c.includes('Mailing list') || c.startsWith('Suggested'))) &&
      back.some((c) => c.includes('Mailing list')),
    { back }
  );

  check('console clean', errors.length === 0, errors);
  await browser.close();
  fs.writeFileSync(path.join(out, 'e2e-results.json'), JSON.stringify(results, null, 2));
  process.exit(results.every((r) => r.ok) ? 0 : 1);
})().catch((e) => {
  console.error(e);
  fs.writeFileSync(
    path.join(out, 'e2e-results.json'),
    JSON.stringify([...results, { error: String(e) }], null, 2)
  );
  process.exit(1);
});
