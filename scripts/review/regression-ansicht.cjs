/* global document, localStorage, sessionStorage, indexedDB, history */
// #415: what a chat pane holds (unsent text, its text selection, the place in the log, the open
// agent) over every supported view switch of the built UI. Started by scripts/review/regression.mjs
// through ansicht.sh (isolated instance, stub agents, synthetic transcript); two clean runs, each in
// its own browser context. REGRESSION_BREAK=ansicht empties the page's storage and reloads while the
// other view is open: the check must fail then.
// Usage: PW=<playwright package> node scripts/review/regression-ansicht.cjs <baseUrl> <fixtureDir> <out> <label>
const { chromium } = require(process.env.PW || 'playwright');
const fs = require('fs');
const path = require('path');

const [BASE, , OUT, LABEL] = process.argv.slice(2);
const BROKEN = process.env.REGRESSION_BREAK === 'ansicht';
const DRAFT = 'Entwurf, der bleibt: Zeile eins';
const PANE = '[data-agent-pane="long-1"][data-chat-pane]';
fs.mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];

const read = (p) =>
  p.evaluate((sel) => {
    const pane = document.querySelector(sel);
    const box = pane?.querySelector('textarea');
    const log = pane?.querySelector('[role=log]');
    return {
      offen: !!pane?.getClientRects().length,
      entwurf: box?.value ?? null,
      auswahl: box ? `${box.selectionStart}-${box.selectionEnd}` : null,
      scroll: log ? Math.round(log.scrollTop) : null,
    };
  }, PANE);

async function run(browser, n) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await context.newPage();
  p.setDefaultTimeout(20000);
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`${BASE}/agents`);
  await p.getByText('Long log', { exact: true }).first().dblclick({ timeout: 60000 });
  await wait(1500);
  const uiView = () =>
    p.getByRole('button', { name: 'UI view', exact: true }).filter({ visible: true });
  if (await uiView().count()) await uiView().first().click();
  await p.locator(`${PANE} [data-chat-key]`).nth(10).waitFor({ timeout: 60000 });
  await wait(2500);
  const b = await p.locator(`${PANE} [role=log]`).boundingBox();
  await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await p.mouse.wheel(0, -6000);
  await wait(2000);
  const box = p.locator(`${PANE} textarea`).first();
  await box.fill(DRAFT);
  await box.evaluate((el) => el.setSelectionRange(8, 15));
  await wait(800);

  const modes = p.getByRole('group', { name: 'Mode' });
  const mode = (name) => () => modes.getByRole('button', { name, exact: true }).click();
  const names = (
    await modes
      .getByRole('button')
      .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') || el.textContent.trim()))
  ).filter((x) => x && x !== 'Agents');
  if (names.length < 3) throw new Error(`only ${names.length} other modes found: ${names}`);
  const steps = [
    ...names.map((name) => [`Modus ${name}`, mode(name), mode('Agents')]),
    [
      'Verlauf zurück/vor',
      () => p.evaluate(() => history.back()),
      () => p.evaluate(() => history.forward()),
    ],
    [
      'Terminal- und UI-Ansicht',
      () => p.locator(PANE).getByRole('button', { name: 'Terminal view', exact: true }).click(),
      () => uiView().first().click(),
    ],
  ];
  for (const [name, away, home] of steps) {
    const before = await read(p);
    let after = {};
    let error = null;
    try {
      await away();
      await wait(900);
      if ((await read(p)).offen) throw new Error('the switch did not leave the view');
      if (BROKEN) {
        await p.evaluate(async () => {
          localStorage.clear();
          sessionStorage.clear();
          for (const db of await indexedDB.databases()) indexedDB.deleteDatabase(db.name);
        });
        await p.reload();
        await wait(1500);
      }
      await home();
      await wait(1500);
      after = await read(p);
    } catch (e) {
      error = e.message.split('\n')[0];
    }
    const lost = ['offen', 'entwurf', 'auswahl'].filter((k) => before[k] !== after[k]);
    if (!(Math.abs(before.scroll - after.scroll) <= 4)) lost.push('scroll');
    const ok = !error && before.offen && before.entwurf === DRAFT && lost.length === 0;
    results.push({ lauf: n, name, ok, before, after, lost, error });
    const why = ok ? '' : ` · verloren: ${lost.join(', ') || '-'}${error ? ` · ${error}` : ''}`;
    console.log(`${ok ? 'PASS' : 'FAIL'} Lauf ${n} · ${name}${why}`);
    if (!ok) {
      await p.screenshot({ path: path.join(OUT, `${LABEL}-fehler-${n}.png`) });
      if (BROKEN) break;
    }
  }
  if (errors.length) {
    results.push({ lauf: n, name: 'Seitenfehler', ok: false, error: errors.join(' | ') });
    console.log(`FAIL Lauf ${n} · Seitenfehler · ${errors.join(' | ')}`);
  }
  await context.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    for (const n of BROKEN ? [1] : [1, 2]) await run(browser, n);
  } finally {
    await browser.close();
    fs.writeFileSync(path.join(OUT, `${LABEL}.json`), JSON.stringify(results, null, 2));
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`SUMME ${results.length} geprüft, ${failed} fehlgeschlagen`);
  process.exit(results.length && !failed ? 0 : 1);
})().catch((e) => {
  // a crash is no finding: regression.mjs tells the two apart by the missing SUMME line
  console.error(`ABBRUCH ${e.message}`);
  process.exit(2);
});
