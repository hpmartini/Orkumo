#!/usr/bin/env node
// Click check of #364 in a packaged app with a second instance (funktionen-lauf.sh, PEER=<port>): both list a
// terminal under the same row id; badge, mark and role of the peer's row are the peer's own settings.
// Usage: PW=<playwright> PEER=<port> node scripts/review/funktionen-peer.cjs <cdpPort> <fixture> <out>
const fs = require('fs');
const path = require('path');
const { chromium } = require(process.env.PW || 'playwright');

const [CDP, FX0, OUT] = process.argv.slice(2);
const FX = fs.realpathSync(FX0);
const A = `http://127.0.0.1:${process.env.ORK_TEST_PORT || 4392}/api`;
const B = `http://127.0.0.1:${process.env.PEER}/api`;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
fs.mkdirSync(OUT, { recursive: true });
const lines = [];
let failed = 0;
const check = (name, ok, detail) => {
  if (!ok) failed++;
  lines.push(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${JSON.stringify(detail)}`);
  console.log(lines.at(-1));
};
const until = async (what, fn, ms = 45_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(400)) {
    const value = await Promise.resolve(fn()).catch(() => null);
    if (value) return value;
  }
  throw new Error(`timeout: ${what}`);
};
const settings = async (base) => (await fetch(`${base}/settings/agent-view`)).json();
const marks = async (base) => {
  const { orchestrators = [], orchestratorRoles = {} } = await settings(base);
  return { orchestrators, orchestratorRoles };
};
const mark = async (base, sid, role) => {
  const res = await fetch(`${base}/settings/agent-view`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ orchestrators: [sid], orchestratorRoles: { [sid]: role } }),
  });
  if (!res.ok) throw new Error(`${base}: ${res.status} ${await res.text()}`);
};
const HIER = '11111111-aaaa-4aaa-8aaa-111111111111';
const DORT = '22222222-bbbb-4bbb-8bbb-222222222222';
const terminal = (sessionId, name, cwd) => ({
  kind: 'interactive',
  pid: process.pid, // the same process id on both machines
  sessionId,
  name,
  cwd,
  status: 'idle',
  startedAt: Date.now(),
});

(async () => {
  await until('peer', async () => (await fetch(`${B}/agents`)).ok);
  const listA = JSON.parse(fs.readFileSync(path.join(FX, 'agents.json'), 'utf8'));
  fs.writeFileSync(
    path.join(FX, 'agents.json'),
    JSON.stringify([...listA, terminal(HIER, 'Chef hier', path.join(FX, 'proj'))])
  );
  fs.writeFileSync(
    path.join(FX, 'b/agents.json'),
    JSON.stringify([terminal(DORT, 'Chef drueben', path.join(FX, 'b/proj'))])
  );
  // a role to assign (the workspace's roles folder)
  const roleDir = path.join(FX, 'userdata/data/orchestrator/roles');
  fs.mkdirSync(roleDir, { recursive: true });
  fs.writeFileSync(path.join(roleDir, 'lotse.md'), '# Lotse\n\nFührt durch den Test.\n');
  await mark(A, HIER, 'rolle-hier');
  await mark(B, DORT, 'rolle-dort');

  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`);
  const page = await until('app window', async () => {
    for (const p of browser.contexts().flatMap((c) => c.pages()))
      if (await p.getByRole('group', { name: 'Mode' }).count()) return p;
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const shot = (name) => page.screenshot({ path: path.join(OUT, `364-${name}.png`) });
  await page.reload();
  const pick = async (from, to) => {
    await page.getByText(new RegExp(`^${from} ▾`)).click();
    await page.getByText(to, { exact: true }).last().click();
    await wait(3000);
  };
  const shown = (text) => page.getByText(text, { exact: true }).filter({ visible: true }).count();
  await until('own row', () => shown('Chef hier'));
  check('dieser Mac: eigene Rolle am Eintrag', (await shown('rolle-hier')) > 0, {});
  await shot('1-hier');

  await pick('This machine', 'Nachbar');
  await until('peer row', () => page.getByText('Interactive sessions').count());
  await wait(3000);
  const toggle = page.getByRole('switch').filter({ visible: true }).last();
  if (!(await shown('Chef drueben'))) await toggle.click();
  await until('peer row', () => shown('Chef drueben'));
  await shot('2-nachbar');
  check('Nachbar: Rolle des Nachbarn am Eintrag', (await shown('rolle-dort')) > 0, {
    eigeneRolleSichtbar: await shown('rolle-hier'),
  });

  const menu = async (item) => {
    await page.getByText('Chef drueben', { exact: true }).first().click({ button: 'right' });
    await wait(500);
    await shot(`menue-${item.source.replace(/\W+/g, '-')}`);
    await page.getByRole('menuitem', { name: item }).first().click();
    await wait(2500);
  };
  const before = await marks(A);
  if (await page.getByText('Orchestrators', { exact: true }).count()) {
    await menu(/Remove orchestrator mark/);
    check('Markierung entfernen ändert den Nachbarn', (await marks(B)).orchestrators.length === 0, {
      nachbar: await marks(B),
    });
  } else
    check('Markierung entfernen ändert den Nachbarn', false, {
      grund: 'nicht als Orchestrator gezeigt',
    });
  if (!(await shown('Chef drueben'))) await toggle.click();
  await until('peer row', () => shown('Chef drueben'));
  await menu(/Mark as orchestrator/);
  check('Markieren landet beim Nachbarn', (await marks(B)).orchestrators.includes(DORT), {
    nachbar: await marks(B),
  });
  check(
    'dieser Mac bleibt unverändert',
    JSON.stringify(await marks(A)) === JSON.stringify(before),
    {
      vorher: before,
      nachher: await marks(A),
    }
  );
  await menu(/lotse/i).catch(() => null);
  const roles = (await marks(B)).orchestratorRoles;
  check('Rolle landet beim Nachbarn', !!roles[DORT] && !(await marks(A)).orchestratorRoles[DORT], {
    nachbar: roles,
  });
  await shot('3-nachbar-rolle');
  await pick('Nachbar', 'This machine');
  await until('own row', () => shown('Chef hier'));
  await shot('4-wieder-hier');
  check(
    'zurück: eigene Rolle, kein Eintrag des Nachbarn',
    (await shown('rolle-hier')) > 0 && !(await shown('Chef drueben')),
    {}
  );
})()
  .catch((error) => {
    failed++;
    lines.push(String(error.stack));
    console.error(error);
  })
  .finally(() => {
    fs.writeFileSync(path.join(OUT, '364.txt'), `${lines.join('\n')}\n`);
    process.exit(failed ? 1 : 0);
  });
