#!/usr/bin/env node
// Check of #370 and #366 in a packaged app with the real omp (funktionen-lauf.sh, CLI=echt): an omp session
// started outside Orkumo is found, marked and given a role without being touched; an orchestrator that
// gets a new session id (`/new`) is in the mark list under the new id at once.
// Usage: PW=<playwright> node scripts/review/funktionen-extern.cjs <cdpPort> <fixture> <out>
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { chromium } = require(process.env.PW || 'playwright');

const [CDP, FX0, OUT] = process.argv.slice(2);
const FX = fs.realpathSync(FX0);
const API = `http://127.0.0.1:${process.env.ORK_TEST_PORT || 4392}/api`;
const CLI = path.join(__dirname, '../../server/orchestrator/orkumo.mjs');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
fs.mkdirSync(OUT, { recursive: true });
const lines = [];
let failed = 0;
const check = (name, ok, detail) => {
  if (!ok) failed++;
  lines.push(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${JSON.stringify(detail)}`);
  console.log(lines.at(-1));
};
const until = async (what, fn, ms = 60_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(500)) {
    const value = await Promise.resolve(fn()).catch(() => null);
    if (value) return value;
  }
  throw new Error(`timeout: ${what}`);
};
const vars = { PATH: process.env.PATH, HOME: path.join(FX, 'home'), ORKUMO_API_URL: API };
const orkumo = (...args) => execFileSync('node', [CLI, ...args], { env: vars, encoding: 'utf8' });
const listed = (...args) => {
  const data = JSON.parse(orkumo('agents', '--json', ...args));
  return data.agents ?? data;
};
// a terminal of its own, as Terminal.app or Ghostty gives one
const TERMINAL = `
import fcntl, os, pty, struct, sys, termios
pid, fd = pty.fork()
if pid == 0:
    os.chdir(sys.argv[1]); os.execvp('omp', ['omp', '--', sys.argv[2]])
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 120, 0, 0))
while True:
    try: os.read(fd, 65536)
    except OSError: break
`;
const outside = (prompt) =>
  spawn('python3', ['-c', TERMINAL, path.join(FX, 'proj2'), prompt], {
    env: { ...vars, TERM: 'xterm-256color' },
    stdio: 'ignore',
  });
const running = [];

(async () => {
  running.push(outside('Externer Chef'), outside('Externe Kontrolle'));
  const both = await until(
    'external omp sessions',
    () => {
      const rows = listed('--all').filter((a) => a.harness === 'omp' && a.pid && !a.paneId);
      return rows.length === 2 && rows;
    },
    20_000
  ).catch((error) => {
    throw new Error(`${error.message}: ${orkumo('agents', '--json', '--all')}`);
  });
  check(
    'extern: mit --all gefunden, ohne --all nicht',
    !listed().some((a) => a.harness === 'omp'),
    {
      alle: both.map((a) => [a.id, a.kind, a.pid]),
    }
  );

  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`);
  const page = await until('app window', async () => {
    for (const p of browser.contexts().flatMap((c) => c.pages()))
      if (await p.getByRole('group', { name: 'Mode' }).count()) return p;
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const shot = (name) => page.screenshot({ path: path.join(OUT, `370-${name}.png`) });
  const roleDir = path.join(FX, 'userdata/data/orchestrator/roles');
  fs.mkdirSync(roleDir, { recursive: true });
  fs.writeFileSync(path.join(roleDir, 'lotse.md'), '# Lotse\n\nFührt durch den Test.\n');
  await page.reload();
  const rows = () => page.getByText('Oh My Pi', { exact: true }).filter({ visible: true });
  await wait(4000);
  await shot('1-vorher');
  check('Seitenleiste: beide ausgeblendet', (await rows().count()) === 0, {});
  const toggle = page.getByRole('switch').filter({ visible: true }).last();
  await toggle.click();
  await until('rows', async () => (await rows().count()) === 2);
  await shot('2-eingeblendet');
  const menu = async (item) => {
    await rows().first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: item }).first().click();
    await wait(2000);
  };
  await menu(/Mark as orchestrator/);
  await menu(/lotse/i);
  await toggle.click();
  await wait(1500);
  await page.reload();
  await wait(4000);
  await shot('3-markiert-nach-neuladen');
  check(
    'nach Neuladen: genau eine Zeile mit Rolle',
    (await rows().count()) === 1 && (await page.getByText('lotse', { exact: true }).count()) === 1,
    {
      zeilen: await rows().count(),
    }
  );
  const plain = listed().filter((a) => a.harness === 'omp');
  const all = listed('--all').filter((a) => a.harness === 'omp');
  check('orkumo agents zeigt nur den markierten', plain.length === 1 && plain[0].role === 'lotse', {
    id: plain.map((a) => a.id),
    rolle: plain[0]?.role,
  });
  const key = (list) => JSON.stringify(list.map((a) => [a.id, a.pid]).sort());
  check('gleiche Sitzungen und Prozesse wie vorher, keine Kopie', key(all) === key(both), {
    vorher: both.map((a) => [a.id, a.pid]),
    nachher: all.map((a) => [a.id, a.pid]),
  });

  // #366: an orchestrator in a pane moves to a new session id
  await page.getByRole('button', { name: /^More: new agent/ }).click();
  await page.getByRole('menuitem', { name: /chat/i }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New chat' });
  await dialog.getByLabel('Task description').fill('Chef in Orkumo');
  await dialog.getByRole('button', { name: /Start chat/ }).click();
  const pane = await until('pane', () =>
    listed('--all').find((a) => a.harness === 'omp' && a.paneId && a.displayState !== 'working')
  );
  const url = `${API}/settings/agent-view`;
  const marks = async () => (await (await fetch(url)).json()).orchestrators;
  await fetch(url, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ orchestrators: [...(await marks()), pane.sessionId] }),
  });
  orkumo('clear', pane.id);
  const next = listed('--all').find((a) => a.paneId === pane.paneId);
  const after = await until(
    'mark moved',
    async () => {
      const list = await marks();
      return list.some((m) => [next.sessionId, next.id].includes(m)) && list;
    },
    5000
  ).catch(marks);
  check(
    '#366: die Liste nennt die neue Kennung nach /new',
    next.sessionId !== pane.sessionId && after.some((m) => [next.sessionId, next.id].includes(m)),
    {
      alt: pane.sessionId,
      neu: next.sessionId,
      liste: after,
    }
  );
})()
  .catch((error) => {
    failed++;
    lines.push(String(error.stack));
    console.error(error);
  })
  .finally(() => {
    running.forEach((p) => p.kill());
    fs.writeFileSync(path.join(OUT, '370.txt'), `${lines.join('\n')}\n`);
    process.exit(failed ? 1 : 0);
  });
