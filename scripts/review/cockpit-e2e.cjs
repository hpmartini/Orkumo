/* global document -- page callbacks run in the browser */
// Cockpit S-01 e2e (AC-3, AC-4): real app, real premium module, real mw CLI, Postfach DB copy (cockpit-instance.sh).
// Usage: node scripts/review/cockpit-e2e.cjs <baseWithModule> <baseWithoutModule> <fixtureDir> <mwBin> <screenshotDir>
// Needs an entry E-90 with recipient e2e-orch and options a/b in <fixtureDir>/postfach.db.
const { chromium } = require('playwright');
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const [base, plain, fx, mw, out] = process.argv.slice(2);
const env = { ...process.env, POSTFACH_DB: `${fx}/postfach.db`, COCKPIT_MD: `${fx}/cockpit.md` };
let fails = 0;
const check = (name, ok, detail) => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
};
const sql = (q) =>
  execFileSync('python3', ['-I', '-c', 'import sqlite3,sys,json; print(json.dumps(sqlite3.connect(sys.argv[1]).execute(sys.argv[2]).fetchall()))', `${fx}/postfach.db`, q], { encoding: 'utf8' });

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  // The isolated HOME has no gh login, so the board API answers 502 by design; everything else counts.
  const boardOnly = (url) => url.includes('/api/board/');
  p.on('console', (m) => m.type() === 'error' && !boardOnly(m.location().url) && errors.push(m.text()));
  p.on('response', async (r) => {
    if (r.status() < 500 || boardOnly(r.url())) return;
    errors.push(`${r.status()} ${r.url()} ${(await r.text().catch(() => '')).slice(0, 200)}`);
  });

  // AC-3: with the module, Cockpit mode renders; no Inbox and no Status anywhere
  await p.goto(`${base}/cockpit`, { waitUntil: 'load' });
  await p.waitForSelector('[data-entry="E-90"]', { timeout: 90000 });
  await p.screenshot({ path: `${out}/cockpit-panel.png` });
  const text = await p.evaluate(() => document.body.innerText);
  check('Cockpit lists the waiting entry E-90', text.includes('Vorschau: Testentscheidung'));
  const mods = await (await p.request.get(`${base}/api/modules`)).json();
  check('module list has no "status"', !mods.some((m) => m.id === 'status'), mods.map((m) => m.id).join(','));
  await p.goto(`${base}/status`, { waitUntil: 'load' });
  await p.waitForURL((u) => !u.pathname.startsWith('/status'), { timeout: 30000 }).catch(() => {});
  check('/status redirects (view removed)', !p.url().includes('/status'), p.url());
  await p.goto(`${base}/agents`, { waitUntil: 'load' });
  await p.waitForTimeout(4000);
  check('no Inbox button on panes', !(await p.locator('[aria-label^="Inbox"]').count()));
  await p.goto(`${base}/cockpit`, { waitUntil: 'load' });
  await p.waitForSelector('[data-entry="E-90"]', { timeout: 90000 });

  // AC-4: click option a -> DB row + cockpit.md + Postfach ENTSCHEIDUNG that wakes the waiting recipient
  const waiter = spawn(mw, ['postfach', 'wait', '--an', 'e2e-orch', '--timeout', '60'], { env });
  let woke = '';
  waiter.stdout.on('data', (d) => (woke += d));
  const done = new Promise((r) => waiter.on('exit', r));
  await p.waitForTimeout(1500);
  const card = p.locator('[data-entry="E-90"]');
  await card.locator('[data-choice="E-90"][data-key="a"]').click();
  await card.locator('[data-send="E-90"]').click();
  await p.waitForFunction(() => /e2e-orch|Postfach/.test(document.querySelector('[data-entry="E-90"]')?.innerText || ''), null, { timeout: 30000 }).catch(() => {});
  const shown = await p
    .waitForFunction(() => /Antwort: a/.test(document.querySelector('[data-entry="E-90"]')?.innerText || ''), null, { timeout: 30000 })
    .then(() => true, () => false);
  check('panel reloads and shows the answer on E-90', shown);
  await p.locator('[data-entry="E-90"]').scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${out}/cockpit-antwort.png` });
  const code = await done;
  const row = JSON.parse(sql("select antwort, status from cockpit_eintrag where id='E-90'"))[0];
  check('DB: E-90 answered', row && /^a\b/.test(row[0]) && row[1].startsWith('entschieden'), JSON.stringify(row));
  check('cockpit.md: Antwort line', /### E-90[\s\S]*?- Antwort: a/.test(fs.readFileSync(`${fx}/cockpit.md`, 'utf8')));
  const msg = JSON.parse(sql("select von, an, typ, thema, text from nachricht where an='e2e-orch' order by id desc limit 1"))[0];
  check('Postfach: ENTSCHEIDUNG to e2e-orch', msg && msg[2] === 'ENTSCHEIDUNG' && msg[3] === 'cockpit E-90', JSON.stringify(msg));
  check('recipient woken (its mw postfach wait ended with the message)', code === 0 && woke.includes('E-90: a'), `exit ${code}`);

  // AC-4 on a migrated entry (no recipient of its own): free text -> answer line in cockpit.md, wakes the default recipient
  const list = await (await p.request.get(`${base}/api/modules/cockpit/eintraege`)).json();
  // prefer one without an `- Antwort:` line, the case where the answer used to get lost
  const pool = list.eintraege.filter((e) => e.id !== 'E-90' && !e.an && !e.von && e.zustand === 'warten');
  const old = pool.find((e) => !/^- Antwort:/m.test(e.markdown || '')) || pool[0];
  if (!old) check('a migrated waiting entry without recipient exists', false);
  else {
    const said = 'e2e Freitext';
    const box = p.locator(`[data-entry="${old.id}"]`);
    await box.locator('textarea').fill(said);
    await box.locator(`[data-send="${old.id}"]`).click();
    await p.waitForFunction((id) => /Antwort eingetragen/.test(document.querySelector(`[data-entry="${id}"]`)?.innerText || ''), old.id, { timeout: 30000 }).catch(() => {});
    const md = fs.readFileSync(`${fx}/cockpit.md`, 'utf8');
    const block = md.split(new RegExp(`^#{3,4} ${old.id}\\b`, 'm'))[1]?.split(/^#{2,4} /m)[0] || '';
    check(`cockpit.md: ${old.id} has the answer line`, block.includes(`- Antwort: ${said}`));
    const m2 = JSON.parse(sql(`select an, thema from nachricht where thema='cockpit ${old.id}' order by id desc limit 1`))[0];
    check(`Postfach: ${old.id} wakes the default recipient`, m2 && m2[0] === 'e2e-orch', JSON.stringify(m2));
  }

  // AC-3 gate: without the premium module the panel is locked (no route, no toggle)
  await p.goto(`${plain}/cockpit`, { waitUntil: 'load' });
  await p.waitForTimeout(5000);
  check('without module /cockpit redirects', !p.url().includes('/cockpit'), p.url());
  check('without module no Cockpit toggle', !(await p.locator('text=Cockpit').count()));
  await p.screenshot({ path: `${out}/ohne-modul.png` });
  check('no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  await b.close();
  console.log(fails ? `${fails} FAIL` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
