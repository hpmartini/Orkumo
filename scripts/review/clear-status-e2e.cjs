// Vertrag CLRS (2026-12-14-orkumo-clear-status), AC-3/AC-4: a real Claude Code background job in an
// isolated Orkumo instance, shaped like the General-Director: its turn ended while one of its own
// shells still runs (`sleep`). Opens the job's pane, types `/clear` into its terminal, then reads the
// row (`/api/agents`) and screenshots the pane; with `--prompt` it types a second prompt after the
// clear and expects working → waiting again. Screenshots show the pane element only (the rail of an
// instance on the real HOME lists private sessions).
//   NODE_PATH=<dir with playwright> node scripts/review/clear-status-e2e.cjs <loopback baseUrl> <cwd> <outDir> <label> [--prompt]
// Writes <outDir>/<label>-*.png and <label>.log, prints `job <id>` (stop it with `claude stop <id>`);
// exits 1 when the row is working after /clear (or, with --prompt, does not work and wait again).
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const [base, cwd, out, label, flag] = process.argv.slice(2);
const withPrompt = flag === '--prompt';
fs.mkdirSync(out, { recursive: true });
const lines = [];
const log = (...a) => {
  const line = `${new Date().toISOString().slice(11, 19)} ${a.join(' ')}`;
  lines.push(line);
  console.log(line);
};

const api = (page, method, url, body) =>
  page.evaluate(
    async ([m, u, b]) => {
      const res = await fetch(u, {
        method: m,
        headers: { 'content-type': 'application/json' },
        ...(b ? { body: JSON.stringify(b) } : {}),
      });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    [method, url, body]
  );

/** The job's row in `/api/agents`, reduced to what the status is made of */
async function row(page, id) {
  const { body } = await api(page, 'GET', '/api/agents');
  const r = (body?.sessions || []).find((s) => s.id === id);
  return r
    ? {
        displayState: r.displayState,
        state: r.state,
        status: r.status,
        turn: r.turn,
        tasks: r.inFlight?.tasks ?? null,
        sessionId: r.sessionId?.slice(0, 8),
      }
    : null;
}

/** Polls the row until `want(row)` or `ms` pass; returns the last row */
async function waitRow(page, id, want, ms) {
  const end = Date.now() + ms;
  let r = null;
  while (Date.now() < end) {
    r = await row(page, id);
    if (r && want(r)) return r;
    await page.waitForTimeout(1000);
  }
  return r;
}

async function typeInPane(pane, page, text) {
  // the UI view's composer types into the pane's terminal, like Hape does
  await pane.getByRole('textbox').last().click();
  await page.keyboard.type(text, { delay: 30 });
  await page.waitForTimeout(600);
  await page.keyboard.press('Meta+Enter');
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  // the preview runs on a tailnet address, not a secure context: the browser has no
  // crypto.randomUUID there (the app in Electron has). Same UUID v4 from getRandomValues
  await page.addInitScript(() => {
    if (!globalThis.crypto.randomUUID)
      globalThis.crypto.randomUUID = () =>
        '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) =>
          (
            c ^
            (globalThis.crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))
          ).toString(16)
        );
  });
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)));
  page.on('pageerror', (e) => errors.push(`pageerror ${e.message.slice(0, 200)}`));
  await page.goto(`${base}/agents`);
  await page.getByRole('button', { name: 'New task', exact: true }).waitFor();

  const name = `clrs-${label}-${Date.now().toString(36)}`;
  const started = await api(page, 'POST', '/api/agents/dispatch', {
    cwd,
    name,
    prompt:
      'Starte mit dem Bash-Tool mit run_in_background=true den Befehl: sleep 1800 . Danach antworte nur mit dem Wort: ok',
  });
  const id = started.body?.id;
  log('job', id, name, started.status);
  if (!id) throw new Error(`dispatch failed: ${JSON.stringify(started)}`);
  const doneAndWaiting = (r) => r.displayState === 'waiting' && r.state === 'done';
  // GD's state is `done` with its shells running; /clear while the CLI still says `working` hides the bug
  let ended = await waitRow(page, id, doneAndWaiting, 90_000);
  log('turn 1 ended', JSON.stringify(ended));

  // open the job like Hape does: its card in the rail
  await page.getByRole('button', { name: /Search agents/ }).click();
  await page.keyboard.type(name);
  await page.keyboard.press('Escape');
  const card = page.locator('[role=option]', { hasText: name }).first();
  await card.click();
  await page.keyboard.press('Enter');
  const pane = page.locator('[data-chat-pane]').filter({ visible: true }).first();
  await pane.waitFor({ timeout: 30_000 });
  /** The pane and the job's card in the rail, each on its own (no other rows in the picture) */
  const shoot = async (step) => {
    await pane.screenshot({ path: path.join(out, `${label}-${step}-pane.png`) });
    await card.screenshot({ path: path.join(out, `${label}-${step}-karte.png`) });
  };
  if (!doneAndWaiting(ended)) {
    // the CLI leaves a dispatched job in `working` at times; a turn typed in the pane ends in `done`
    await typeInPane(pane, page, 'Antworte nur mit dem Wort: eins');
    ended = await waitRow(page, id, doneAndWaiting, 180_000);
    log('turn 2 ended', JSON.stringify(ended));
  }
  await page.waitForTimeout(6000);
  await shoot('1-vor-clear');
  log('before /clear', JSON.stringify(await row(page, id)));

  await typeInPane(pane, page, '/clear');
  for (const s of [5, 10, 20, 30]) {
    await page.waitForTimeout(s === 5 ? 5000 : s === 10 ? 5000 : 10_000);
    log(`clear+${s}s`, JSON.stringify(await row(page, id)));
  }
  const afterClear = await row(page, id);
  await shoot('2-nach-clear');
  // only a clear in GD's state (`done`, shells running) tests the bug
  let ok = doneAndWaiting(ended) && !!afterClear && afterClear.displayState !== 'working';

  if (withPrompt) {
    await typeInPane(
      pane,
      page,
      'Führe mit dem Bash-Tool im Vordergrund den Befehl sleep 20 aus. Danach antworte nur mit dem Wort: zwei'
    );
    const working = await waitRow(page, id, (r) => r.displayState === 'working', 30_000);
    log('prompt 2', JSON.stringify(working));
    await shoot('3-prompt-arbeitet');
    const back = await waitRow(page, id, (r) => r.displayState === 'waiting', 120_000);
    await page.waitForTimeout(3000);
    log('prompt 2 ended', JSON.stringify(back));
    await shoot('4-prompt-fertig');
    ok = ok && working?.displayState === 'working' && back?.displayState === 'waiting';
  }
  log('console errors', errors.length ? JSON.stringify(errors) : 'none');
  log('result', ok ? 'PASS' : 'FAIL');
  fs.writeFileSync(path.join(out, `${label}.log`), `${lines.join('\n')}\n`);
  await browser.close();
  process.exit(ok ? 0 : 1);
})();
