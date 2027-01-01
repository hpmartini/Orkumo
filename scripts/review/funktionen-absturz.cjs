#!/usr/bin/env node
// A crash stays where it happens, in the packaged app (contract A-164, AC-5), while an agent works:
//   server    a timer of the module "ticker" throws: server, agents, other modules answer on
//   module    the view of "ticker" dies: its area says so, "ruhig" next to it runs, "Load again" works
//   views     broken answers (every list holds `null`) for one built-in view after the other: the view
//             shows a message or copes, the draft in the open agent stays, the agent still answers
// Usage: PW=<playwright> node scripts/review/funktionen-absturz.cjs <cdpPort> <fixture> <out>
//   MODULES has to hold test/fixtures/absturz/{ticker,ruhig}
const fs = require('fs');
const path = require('path');
const { chromium } = require(process.env.PW || 'playwright');

const [CDP, FX, OUT] = process.argv.slice(2);
const API = `http://127.0.0.1:${process.env.ORK_TEST_PORT || 4392}/api`;
fs.mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const lines = [];
let failed = 0;
const check = (ok, what) => {
  if (!ok) failed++;
  lines.push(`${ok ? 'PASS' : 'FAIL'}  ${what}`);
  console.log(lines.at(-1));
};
const until = async (fn, ms = 60_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(300)) {
    const value = await Promise.resolve(fn()).catch(() => null);
    if (value) return value;
  }
  return null;
};
const get = async (route) =>
  (await fetch(API + route, { headers: { connection: 'close' } })).json();
const agents = async () => (await get('/orchestrator/overview?all=1&text=0')).agents;
const given = () =>
  fs
    .readFileSync(path.join(FX, 'modell.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(JSON.parse);
const asked = (text) => given().some((r) => r.main && r.given.some((t) => t.includes(text)));
/** Every list becomes [null], every text stays */
const broken = (v) =>
  Array.isArray(v)
    ? [null]
    : v && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, broken(x)]))
      : v;

(async () => {
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`);
  const page = await until(async () => {
    for (const p of browser.contexts().flatMap((c) => c.pages()))
      if (await p.getByRole('group', { name: 'Mode' }).count()) return p;
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  page.setDefaultTimeout(15_000);
  const button = (name) =>
    page.getByRole('group', { name: 'Mode' }).getByRole('button', { name, exact: true });
  const mode = async (name) => {
    if ((await button(name).getAttribute('aria-pressed')) !== 'true') await button(name).click();
  };
  const shot = (name) => page.screenshot({ path: path.join(OUT, `absturz-${name}.png`) });

  // an agent with an open chat and a draft in it
  const dialog = page.getByRole('dialog').filter({ has: page.getByLabel('Task description') });
  await mode('Agents');
  await page.getByRole('button', { name: /^More: new agent/ }).click();
  await page.getByRole('menuitem', { name: /chat/i }).first().click();
  await dialog.waitFor();
  const picker = dialog
    .getByRole('button', { name: /Harness/ })
    .or(dialog.getByRole('combobox', { name: /Harness/ }))
    .first();
  if (!(await picker.innerText()).includes('Oh My Pi')) {
    await picker.click();
    await page.getByRole('option', { name: 'Oh My Pi', exact: true }).click();
  }
  await dialog.getByLabel('Task description').fill('Zeuge des Absturzes');
  await dialog.getByRole('button', { name: /^Start chat/ }).click();
  const agent = await until(
    async () => (await agents()).find((a) => a.pid && a.sessionId),
    120_000
  );
  const id = agent.paneId ?? agent.id;
  const pane = page.locator(`[data-agent-pane="${id}"]`);
  if (!(await pane.filter({ visible: true }).count()))
    await page.locator(`[role="option"][data-session-id="${agent.id}"]`).first().dblclick();
  const ui = pane.getByRole('button', { name: 'UI view', exact: true });
  await pane.first().waitFor();
  if (await ui.filter({ visible: true }).count()) await ui.filter({ visible: true }).click();
  const box = page.locator(`[data-agent-pane="${id}"][data-chat-pane] textarea`).first();
  let turn = 0;
  /** The agent still takes a message in its open window and its process is the same */
  const lives = async (after) => {
    await mode('Agents');
    const text = `Lebenszeichen ${++turn}`;
    const draft = turn === 1 ? '' : 'Entwurf bleibt';
    const kept = (await box.inputValue()) === draft;
    await box.fill(text);
    await pane.getByRole('button', { name: 'Send message' }).click();
    const arrived = await until(() => asked(text));
    const same = (await agents()).find((a) => (a.paneId ?? a.id) === id)?.pid === agent.pid;
    await until(async () => (await box.inputValue()) === '', 10_000);
    await box.fill('Entwurf bleibt');
    await wait(600);
    check(
      kept && arrived && same,
      `${after}: Agent arbeitet weiter, Entwurf und Prozess unverändert`
    );
  };
  await lives('vorher');

  // ---- server: a timer of a module throws
  await get('/modules/ticker/boom');
  await wait(1500);
  check((await get('/modules/ruhig/ping')).ok, 'Server-Absturz im Modul: Nachbarmodul antwortet');
  const list = await get('/modules');
  const row = JSON.stringify(list).match(/ticker timer failed/);
  check(row, 'Server-Absturz im Modul: Modulliste nennt den Fehler beim Modul');
  await lives('Server-Absturz im Modul');

  // ---- module view
  await mode('Ticker');
  await page.getByRole('button', { name: 'Crash', exact: true }).click();
  check(
    await until(() => page.getByText('This view could not be shown').isVisible(), 5000),
    'Modul-Ansicht abgestürzt: Meldung statt leerer Fläche'
  );
  await shot('modul');
  await mode('Ruhig');
  check(
    await until(() => page.getByText('ruhig läuft').isVisible(), 5000),
    'Nachbarmodul wird gezeigt'
  );
  await mode('Ticker');
  await page.getByRole('button', { name: 'Load again' }).click();
  check(
    await until(() => page.getByRole('button', { name: 'Crash', exact: true }).isVisible(), 5000),
    'Modul-Ansicht: „Load again“ bringt sie zurück'
  );
  await lives('Modul-Ansicht abgestürzt');

  // ---- built-in views with broken answers
  const names = await page
    .getByRole('group', { name: 'Mode' })
    .getByRole('button')
    .evaluateAll((l) => l.map((b) => b.getAttribute('aria-label')));
  let stopped = 0;
  for (const name of names.filter((n) => !['Agents', 'Ticker', 'Ruhig'].includes(n))) {
    await mode('Agents');
    let hits = 0;
    const handler = async (route) => {
      const url = route.request().url();
      if (
        route.request().method() !== 'GET' ||
        /agents|sessions|orchestrator|settings|chat|\.js|\.css|modules$/.test(url)
      )
        return route.fallback();
      try {
        const res = await route.fetch();
        const data = await res.json();
        hits++;
        await route.fulfill({ response: res, json: broken(data) });
      } catch {
        await route.fallback().catch(() => {});
      }
    };
    await page.route(/\/api\//, handler);
    await page.reload();
    await until(() => button('Agents').isVisible());
    await mode(name);
    await wait(4000);
    const notice = page.locator('[data-view-failed]').filter({ visible: true });
    const dead = (await notice.count())
      ? await notice.first().getAttribute('data-view-failed')
      : '';
    const text = (await page.locator('body').innerText()).trim();
    await shot(name.toLowerCase().replace(/\W+/g, '-'));
    if (dead) stopped++;
    check(
      text.length > 40 && (await button('Agents').isVisible()),
      `${name} mit kaputten Antworten (${hits}): ${dead ? `nur „${dead}“ angehalten, mit Meldung` : 'Ansicht hält'}`
    );
    await page.unroute(/\/api\//, handler);
    if (dead) {
      await wait(500);
      await notice.first().getByRole('button', { name: 'Open again' }).click();
      const back = await until(async () => !(await notice.count()), 3000);
      if (!back) {
        await page.reload(); // the broken answer is still cached in the view
        await until(() => button(name).isVisible());
      }
      check(await until(async () => !(await notice.count()), 8000), `${name}: danach wieder da`);
    }
    await lives(`${name} mit kaputten Antworten`);
  }
  check(stopped > 0, `${stopped} eingebaute Ansichten wurden wirklich zum Absturz gebracht`);
  lines.push(`SUMME ${failed} fehlgeschlagen`);
  console.log(lines.at(-1));
  fs.writeFileSync(path.join(OUT, 'absturz.txt'), `${lines.join('\n')}\n`);
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch((error) => {
  console.error(lines.join('\n'), error);
  process.exit(2);
});
