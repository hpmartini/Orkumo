#!/usr/bin/env node
// Click check of #365 in a packaged app with the real claude and omp (funktionen-lauf.sh, CLI=echt):
// `orkumo clear` empties a session in its pane, role and report stay, a pending handoff is taken, and
// `orkumo stop` holds while the pane is open and after a reload.
// Usage: PW=<playwright> node scripts/review/funktionen-clear.cjs <cdpPort> <fixture> <out>
const { execFileSync, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { chromium } = require(process.env.PW || 'playwright');

const [CDP, FX0, OUT] = process.argv.slice(2);
const FX = fs.realpathSync(FX0);
const API = `http://127.0.0.1:${process.env.ORK_TEST_PORT || 4392}/api`;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
fs.mkdirSync(OUT, { recursive: true });
const lines = [];
let failed = 0;
const check = (name, ok, detail) => {
  if (!ok) failed++;
  lines.push(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${JSON.stringify(detail)}`);
  console.log(lines.at(-1));
};
const api = async (method, route, body) => {
  const res = await fetch(API + route, {
    method,
    headers: { 'content-type': 'application/json', connection: 'close' },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${route}: ${res.status} ${JSON.stringify(data)}`);
  return data;
};
const CLI = path.join(__dirname, '../../server/orchestrator/orkumo.mjs');
const orkumo = (args, as) => {
  const vars = { PATH: process.env.PATH, HOME: path.join(FX, 'home'), ORKUMO_API_URL: API };
  // what the CLI finds inside the agent: its pane and its session
  if (as) {
    vars.ORKUMO_PANE_ID = as.paneId;
    if (as.harness === 'omp') vars.PI_SESSION_ID = as.sessionId;
    else Object.assign(vars, { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: as.sessionId });
  }
  try {
    return { code: 0, text: execFileSync('node', [CLI, ...args], { env: vars, encoding: 'utf8' }) };
  } catch (error) {
    return { code: error.status, text: `${error.stdout}${error.stderr}` };
  }
};
const until = async (what, fn, ms = 60_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(500)) {
    const value = await fn();
    if (value) return value;
  }
  throw new Error(`timeout: ${what}`);
};
const agents = async () => (await api('GET', '/orchestrator/overview?all=1&text=0')).agents;
const inPane = async (pane) => (await agents()).find((a) => a.paneId === pane);
const requests = () =>
  fs.existsSync(path.join(FX, 'modell.jsonl'))
    ? fs
        .readFileSync(path.join(FX, 'modell.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(JSON.parse)
    : [];
const asked = (text) =>
  requests()
    .filter((r) => r.main && r.given.some((t) => t.includes(text)))
    .at(0);
const idle = (pane) =>
  until(`${pane} idle`, async () => {
    const a = await inPane(pane);
    return a?.sessionId && !['working'].includes(a.displayState) && a;
  });

(async () => {
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`);
  const page = await until('app window', async () => {
    for (const p of browser.contexts().flatMap((c) => c.pages()))
      if (
        await p
          .getByRole('group', { name: 'Mode' })
          .count()
          .catch(() => 0)
      )
        return p;
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const shot = (name) => page.screenshot({ path: path.join(OUT, `${name}.png`) });
  const open = async (pane) => {
    const row = await inPane(pane);
    const entry = page.getByText(row.name, { exact: true }).first();
    try {
      await entry.dblclick({ timeout: 8000 });
    } catch (error) {
      await shot('fehler-oeffnen');
      console.error('row', JSON.stringify(row));
      throw error;
    }
    await wait(2500);
  };

  const dialog = page.getByRole('dialog', { name: 'New chat' });
  // omp starts like a user does it: in the New chat dialog (its default harness)
  const start = async (harness, folder, prompt) => {
    if (harness === 'claude') {
      const { paneId } = await api('POST', '/orchestrator/panes', {
        harness,
        cwd: path.join(FX, folder),
        prompt,
      });
      return paneId;
    }
    const known = new Set((await agents()).map((x) => x.paneId));
    await page.getByRole('button', { name: /^More: new agent/ }).click();
    await page.getByRole('menuitem', { name: /chat/i }).first().click();
    await dialog.waitFor();
    await wait(400);
    await dialog.getByLabel('Task description').fill(prompt);
    await shot(`${harness}-0-dialog`);
    await dialog.getByRole('button', { name: /Start chat/ }).click();
    const row = await until('omp pane', async () =>
      (await agents()).find((x) => x.paneId && x.pid && !known.has(x.paneId))
    );
    return row.paneId;
  };

  for (const harness of (process.env.HARNESSES || 'claude,omp').split(',')) {
    const word = `Kennwort-${harness}-Apfel`;
    const paneId = await start(harness, 'proj', `Merke dir ${word}`);
    await until(`${harness} answers`, () => asked(word));
    const before = await idle(paneId);
    const settings = await api('GET', '/settings/agent-view');
    delete settings.version;
    await api('PUT', '/settings/agent-view', {
      ...settings,
      orchestrators: [...(settings.orchestrators ?? []), before.sessionId],
      orchestratorRoles: { ...settings.orchestratorRoles, [before.sessionId]: `rolle-${harness}` },
    });
    orkumo(['send', before.id, `zweite Frage ${harness}`]);
    const second = await until('second turn', () => asked(`zweite Frage ${harness}`));
    check(
      `${harness}: vorher kennt die Sitzung den Verlauf`,
      JSON.stringify(second.given).includes(word),
      {
        nachrichten: second.messages,
      }
    );
    await idle(paneId);
    await open(paneId);
    await shot(`${harness}-1-vor-clear`);

    if (!process.env.ONLY_STOP) {
      const handoff = path.join(FX, `uebergabe-${harness}.md`);
      fs.writeFileSync(handoff, `---\nziel: Birne ${harness}\nstand: offen\n---\n\n# Übergabe\n`);
      const pending = path.join(FX, 'home/.claude/handoffs/.pending');
      fs.mkdirSync(pending, { recursive: true });
      const marker = path.join(pending, `orkumo-pane-${paneId}`.replace(/[^A-Za-z0-9]+/g, '-'));
      fs.writeFileSync(marker, `${handoff}\ntest\n`);
      const cleared = orkumo(['clear', before.id]);
      check(`${harness}: orkumo clear meldet Erfolg`, cleared.code === 0, cleared);
      await wait(2000);
      await shot(`${harness}-2-nach-clear`);
      const after = await until('row after clear', async () => {
        const a = await inPane(paneId);
        return a?.sessionId && a.sessionId !== before.sessionId && a;
      });
      check(`${harness}: gleiche Pane, gleicher Prozess, neue Sitzung`, after.pid === before.pid, {
        pid: [before.pid, after.pid],
        id: [before.id, after.id],
      });
      check(
        `${harness}: Rolle bleibt`,
        after.orchestrator === true && after.role === `rolle-${harness}`,
        {
          orchestrator: after.orchestrator,
          role: after.role,
        }
      );
      check(`${harness}: Übergabe eingelöst`, !fs.existsSync(marker), {});
      orkumo(['send', after.id, `dritte Frage ${harness}`]);
      const third = await until('third turn', () => asked(`dritte Frage ${harness}`));
      const seen = JSON.stringify(third.given);
      check(
        `${harness}: Kontext leer, Übergabe da`,
        !seen.includes(word) && seen.includes(handoff),
        {
          nachrichten: third.messages,
          altesWort: seen.includes(word),
          uebergabe: seen.includes(handoff),
        }
      );
      const report = path.join(FX, `bericht-${harness}.json`);
      fs.writeFileSync(
        report,
        JSON.stringify({
          schemaVersion: 1,
          orchestrator: { id: `rolle-${harness}` },
          reportedAt: new Date().toISOString(),
          summary: 'Nach dem Zurücksetzen',
          projects: [],
          inbox: [],
        })
      );
      const sent = orkumo(['report', report], { paneId, harness, sessionId: after.sessionId });
      check(`${harness}: orkumo report geht weiter`, sent.code === 0, sent);
      await idle(paneId);
      await shot(`${harness}-3-weiter`);
    }

    // a worker, its pane open, is stopped through the CLI
    const worker = { paneId: await start(harness, 'proj2', `Arbeiter ${harness}`) };
    await until('worker answers', () => asked(`Arbeiter ${harness}`));
    const row = await idle(worker.paneId);
    await open(worker.paneId);
    const running = () =>
      execSync(
        `ps -axo pid=,command= | grep -v grep | grep -F '${row.sessionId}' | grep -cE '(omp|claude) ' || true`,
        {
          encoding: 'utf8',
        }
      ).trim();
    const stopped = orkumo(['stop', row.id]);
    await wait(12_000);
    const late = await inPane(worker.paneId);
    await shot(`${harness}-4-nach-stop`);
    check(`${harness}: stop hält bei offener Pane`, stopped.code === 0 && !late?.pid, {
      meldung: stopped.text.trim(),
      pid: [row.pid, late?.pid ?? null],
      prozesse: running(),
    });
    await page.reload();
    await wait(12_000);
    const reloaded = await inPane(worker.paneId);
    await shot(`${harness}-5-nach-stop-neu-geladen`);
    check(`${harness}: stop hält nach Neuladen`, !reloaded?.pid, { pid: reloaded?.pid ?? null });
  }
  fs.writeFileSync(path.join(OUT, 'clear.txt'), `${lines.join('\n')}\n`);
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch((error) => {
  console.error(error);
  fs.writeFileSync(path.join(OUT, 'clear.txt'), `${lines.join('\n')}\n${error.stack}\n`);
  process.exit(2);
});
