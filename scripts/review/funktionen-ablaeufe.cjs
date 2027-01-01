#!/usr/bin/env node
/* global window, document */
// Five whole workflows in a packaged app, clicked like a user does (contract A-164, AC-4), with the real
// claude and omp against the local model stub (funktionen-lauf.sh, CLI=echt GITHUB=stub):
//   issue     board issue -> start agent -> watch -> step in -> pull request -> clean up
//   chat      new chat, draft over mode switches and terminal/UI view, second turn, stop
//   split     two agents side by side, a message to each, reload, both conversations still there
//   code      project in the code editor, a shell in the agent's folder, a command in it
//   leitung   orchestrator mark, message between agents, cockpit answer, a setting survives a reload
// Rounds: 1 plain, 2 with the connection cut while an agent works, 3 with 20 sessions. After an app
// restart (PHASE 2) the open tabs, the draft and the setting are checked, then three more rounds.
// Usage: PW=<playwright> node scripts/review/funktionen-ablaeufe.cjs <cdpPort> <fixture> <out>
//   ONLY=issue,chat  ROUNDS=1  VIDEO=0
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { chromium } = require(process.env.PW || 'playwright');

const [CDP, FX0, OUT] = process.argv.slice(2);
const FX = fs.realpathSync(FX0);
const PHASE = Number(process.env.PHASE || 1);
const ROUNDS = (process.env.ROUNDS || '1,2,3').split(',').map(Number);
const SESSIONS = Number(process.env.SESSIONS || 20);
const API = `http://127.0.0.1:${process.env.ORK_TEST_PORT || 4392}/api`;
const CLI = path.join(__dirname, '../../server/orchestrator/orkumo.mjs');
const KEEP = path.join(FX, 'ablaeufe-vor-neustart.json');
fs.mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const protocol = [];
const note = (line) => {
  protocol.push(line);
  console.log(line);
  fs.writeFileSync(path.join(OUT, `protokoll-${PHASE}.txt`), `${protocol.join('\n')}\n`);
};
const expect = (ok, what) => {
  if (!ok) throw new Error(what);
};
const until = async (what, fn, ms = 90_000) => {
  let last;
  for (const end = Date.now() + ms; Date.now() < end; await wait(400)) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = error.message;
    }
  }
  throw new Error(`Zeit abgelaufen: ${what} (${JSON.stringify(last) ?? ''})`);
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
const agents = async () => (await api('GET', '/orchestrator/overview?all=1&text=0')).agents;
const orkumo = (args) =>
  execFileSync('node', [CLI, ...args], {
    env: { PATH: process.env.PATH, HOME: path.join(FX, 'home'), ORKUMO_API_URL: API },
    encoding: 'utf8',
  });
const given = () =>
  fs
    .readFileSync(path.join(FX, 'modell.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(JSON.parse)
    .filter((r) => r.main);
// Claude puts reminders after the question, so it is not always the last message
const asked = (text) => given().some((r) => r.given.some((t) => t.includes(text)));
const github = () => JSON.parse(fs.readFileSync(path.join(FX, 'github.json'), 'utf8'));

(async () => {
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`);
  const page = await until('App-Fenster', async () => {
    for (const p of browser.contexts().flatMap((c) => c.pages()))
      if (await p.getByRole('group', { name: 'Mode' }).count()) return p;
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  page.setDefaultTimeout(15_000);
  // "Delete this session?" is a system question
  page.on('dialog', (question) => question.accept().catch(() => {}));
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');

  // ---- video: frames of the window, put together by ffmpeg
  const frames = path.join(OUT, `.frames-${PHASE}`);
  const film = { on: process.env.VIDEO !== '0', list: [] };
  cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    const at = metadata.timestamp;
    if (film.list.length && at - film.list.at(-1).at < 0.25) return;
    const file = path.join(frames, `${String(film.list.length).padStart(6, '0')}.jpg`);
    film.list.push({ at, file });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
  });
  const startFilm = async () => {
    if (!film.on) return;
    fs.rmSync(frames, { recursive: true, force: true });
    fs.mkdirSync(frames, { recursive: true });
    film.list = [];
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 55,
      maxWidth: 1100,
      maxHeight: 700,
    });
  };
  const endFilm = async (name) => {
    if (!film.on || !film.list.length) return;
    await cdp.send('Page.stopScreencast').catch(() => {});
    const list = film.list.map((f, i) => {
      const next = film.list[i + 1]?.at ?? f.at + 1;
      return `file '${f.file}'\nduration ${Math.min(next - f.at, 2).toFixed(2)}`;
    });
    fs.writeFileSync(path.join(frames, 'list.txt'), list.join('\n'));
    execFileSync('ffmpeg', [
      ...['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0'],
      ...['-i', path.join(frames, 'list.txt'), '-vf', 'scale=1100:-2,setpts=PTS/2,fps=8'],
      ...['-c:v', 'libx264', '-crf', '32', '-pix_fmt', 'yuv420p', path.join(OUT, `${name}.mp4`)],
    ]);
    fs.rmSync(frames, { recursive: true, force: true });
  };

  // ---- the app, by its visible names
  // a click on the active mode would hide its side panel
  const mode = async (name) => {
    const button = page
      .getByRole('group', { name: 'Mode' })
      .getByRole('button', { name, exact: true });
    if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  };
  const rowOf = (id) => page.locator(`[role="option"][data-session-id="${id}"]`);
  const paneOf = (paneId) => page.locator(`[data-agent-pane="${paneId}"]`);
  const chatOf = (paneId) => page.locator(`[data-agent-pane="${paneId}"][data-chat-pane]`);
  const dialog = page.getByRole('dialog').filter({ has: page.getByLabel('Task description') });
  const key = (a) => a.paneId ?? a.id;
  const find = async (id) => (await agents()).find((a) => key(a) === id);
  const idle = (id) =>
    until(`${id} wartet`, async () => {
      const a = await find(id);
      return a?.sessionId && a.displayState !== 'working' && a;
    });
  const pickHarness = async (name) => {
    const picker = dialog
      .getByRole('button', { name: /Harness/ })
      .or(dialog.getByRole('combobox', { name: /Harness/ }))
      .first();
    if ((await picker.innerText()).includes(name)) return;
    await picker.click();
    await page.getByRole('option', { name, exact: true }).click();
  };
  /** Starts the open composer and returns the key of the agent that appears */
  const launch = async (known) => {
    await dialog.getByRole('button', { name: /^(Start (chat|agent)|Dispatch and attach)/ }).click();
    const row = await until('neuer Agent', async () =>
      (await agents()).find((a) => a.pid && a.sessionId && !known.has(key(a)))
    );
    return key(row);
  };
  const keys = async () => new Set((await agents()).map(key));
  const newChat = async (harness, text) => {
    const known = await keys();
    await page.getByRole('button', { name: /^More: new agent/ }).click();
    await page.getByRole('menuitem', { name: /chat/i }).first().click();
    await dialog.waitFor();
    await wait(300);
    await pickHarness(harness);
    const folder = path.join(FX, 'proj');
    const shown = dialog.locator('button', { hasText: FX });
    if ((await shown.innerText()).trim() !== folder) {
      await shown.click();
      await page.getByPlaceholder('/absolute/path').fill(folder);
      await page.getByRole('button', { name: 'Use path' }).click();
      await dialog.waitFor();
    }
    await dialog.getByLabel('Task description').fill(text);
    return launch(known);
  };
  /** Opens the agent with a double-click on its row and shows its UI view */
  const open = async (id) => {
    const a = await find(id);
    if (!(await paneOf(id).filter({ visible: true }).count())) {
      await rowOf(a.id).or(rowOf(id)).first().dblclick();
      await paneOf(id).filter({ visible: true }).first().waitFor();
    }
    const ui = paneOf(id).getByRole('button', { name: 'UI view', exact: true });
    if (await ui.filter({ visible: true }).count()) await ui.filter({ visible: true }).click();
    await chatOf(id).filter({ visible: true }).waitFor();
  };
  const say = async (id, text) => {
    const box = chatOf(id).locator('textarea').first();
    await box.fill(text);
    await chatOf(id).getByRole('button', { name: 'Send message' }).click();
    await until(`„${text.slice(0, 30)}“ angekommen`, () => asked(text));
  };
  const sees = (id, text) =>
    until(`„${text}“ im Chat`, () =>
      chatOf(id).locator('[role=log]').getByText(text, { exact: false }).first().isVisible()
    );
  const menu = async (id, item) => {
    const a = await find(id);
    await rowOf(a.id).or(rowOf(id)).first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: item }).first().click();
  };
  const confirm = async () => {
    const ask = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await wait(400);
    const yes = ask.getByRole('button', { name: /^(Stop|Delete|Remove|Yes)/ });
    if (await yes.count()) await yes.last().click();
  };
  const stop = async (id) => {
    await menu(id, /^Stop$/);
    await confirm();
    await until(`${id} beendet`, async () => !(await find(id))?.pid);
    // a background job stays listed after its stop until it is deleted
    const row = await find(id);
    if (row?.kind === 'background') {
      await menu(id, /^Delete/);
      await confirm();
      await until(`${id} gelöscht`, async () => !(await find(id)));
    }
  };
  const cut = async (ms) => {
    const offline = (value) =>
      cdp.send('Network.emulateNetworkConditions', {
        offline: value,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
    await offline(true);
    await wait(ms);
    await offline(false);
  };

  const toggle = page.getByRole('switch', { name: 'Interactive sessions' });
  const interactive = async () => (await toggle.getAttribute('aria-checked')) === 'true';

  const flows = {
    async issue(tag, round) {
      await mode('Board');
      await page.getByText('Antwort auf die große Frage prüfen').first().click();
      const known = await keys();
      await page.getByRole('button', { name: 'Start agent', exact: true }).click();
      await dialog.waitFor();
      const box = dialog.getByLabel('Task description');
      const text = await until('Aufgabe vorbelegt', () => box.inputValue());
      expect(/issues\/1|#1/.test(text), `Aufgabe nennt das Issue nicht: ${text}`);
      await pickHarness('Claude Code');
      await box.fill(`${text}\n${tag} Plan nennen`);
      const id = await launch(known);
      await until('Auftrag beim Agenten', () => asked(`${tag} Plan nennen`));
      await idle(id);
      await open(id);
      await sees(id, 'Antwort');
      const branch = `pr-${tag}`;
      const pr = `gh pr create --title 'Zahl geprüft ${tag}' --body 'Closes #1' --head ${branch}`;
      if (round === 2) setTimeout(() => cut(5000), 300);
      await say(id, `${tag} bitte RUN<git checkout -q -b ${branch} && ${pr}>`);
      const pull = await until('Pull Request angelegt', () =>
        github().pulls?.find((p) => p.head === branch)
      );
      await idle(id);
      await mode('Pull Requests');
      await until('Pull Request sichtbar', () =>
        page.getByText(`Zahl geprüft ${tag}`).first().isVisible()
      );
      await mode('Board');
      await mode('Agents');
      await stop(id);
      return `Agent ${id}, PR #${pull.number}, beendet`;
    },

    async chat(tag, round) {
      await mode('Agents');
      const id = await newChat('Oh My Pi', `${tag} erste Frage`);
      await until('erste Frage', () => asked(`${tag} erste Frage`));
      await idle(id);
      await open(id);
      const box = chatOf(id).locator('textarea').first();
      await box.fill(`${tag} zweite Frage`);
      for (const name of ['Issues', 'Dashboard', 'Board']) {
        if (name === 'Dashboard')
          await page.getByRole('button', { name: 'Open dashboard' }).click();
        else await mode(name);
        await wait(500);
      }
      await mode('Agents');
      expect((await box.inputValue()) === `${tag} zweite Frage`, 'Entwurf nach Moduswechsel weg');
      await chatOf(id).getByRole('button', { name: 'Terminal view', exact: true }).click();
      await wait(600);
      await open(id);
      expect((await box.inputValue()) === `${tag} zweite Frage`, 'Entwurf nach Terminal weg');
      if (round === 2) {
        await cut(5000);
        await wait(2500);
        expect((await box.inputValue()) === `${tag} zweite Frage`, 'Entwurf nach Abriss weg');
      }
      await say(id, `${tag} zweite Frage`);
      await idle(id);
      await sees(id, `${tag} zweite Frage`);
      const last = given()
        .filter((r) => r.given.some((t) => t.includes(`${tag} erste Frage`)))
        .at(-1);
      const times = last.given.filter((t) => t.includes(`${tag} zweite Frage`)).length;
      expect(times === 1, `zweite Frage kam ${times}-mal an`);
      await stop(id);
      return `Agent ${id}, Entwurf blieb, zwei Züge, beendet`;
    },

    async split(tag, round) {
      await mode('Agents');
      const a = await newChat('Claude Code', `${tag} links`);
      await until('links', () => asked(`${tag} links`));
      const b = await newChat('Oh My Pi', `${tag} rechts`);
      await until('rechts', () => asked(`${tag} rechts`));
      await idle(a);
      await idle(b);
      await open(b);
      await open(a);
      const tab = page.locator('[role="tab"][aria-selected="true"]');
      await tab.first().hover();
      await page
        .getByRole('button', { name: /^Split .* right/ })
        .first()
        .click();
      await wait(600);
      const both = async () =>
        (await paneOf(a).filter({ visible: true }).count()) &&
        (await paneOf(b).filter({ visible: true }).count());
      await wait(800);
      if (!(await both())) {
        // the button opened the list of what can go into the free half
        const row = await find(b);
        const choice = [b, row.id].map((x) => `[data-option-id="s:${x}"]`).join(',');
        await page.locator(choice).filter({ visible: true }).first().click();
      }
      await until('beide nebeneinander', both);
      await open(a);
      await open(b);
      if (round === 2) setTimeout(() => cut(4000), 200);
      await say(a, `${tag} nur links`);
      await say(b, `${tag} nur rechts`);
      await idle(a);
      await idle(b);
      await page.reload();
      await until('beide nach Neuladen', both, 60_000);
      await sees(a, `${tag} nur links`);
      await sees(b, `${tag} nur rechts`);
      expect(
        !(await chatOf(a).getByText(`${tag} nur rechts`).count()),
        'Nachricht im falschen Fenster'
      );
      await stop(a);
      await stop(b);
      return `Agenten ${a} und ${b}, Aufteilung überstand das Neuladen`;
    },

    async code(tag, round) {
      await mode('Agents');
      const id = await newChat('Oh My Pi', `${tag} Code`);
      await until('Code', () => asked(`${tag} Code`));
      await idle(id);
      await mode('Code');
      if (round === 2) await cut(3000);
      await page
        .getByRole('button', { name: /Folder|Open a project/ })
        .first()
        .click();
      await page.getByText('proj', { exact: true }).filter({ visible: true }).last().click();
      const editor = await until(
        'Editor',
        () => page.frames().find((f) => /folder=|code-server|vscode/.test(f.url())),
        60_000
      );
      await editor.getByText('index.ts').first().waitFor({ timeout: 60_000 });
      await mode('Agents');
      const shells = new Set(
        await page
          .locator('[data-agent-pane]')
          .evaluateAll((l) => l.map((e) => e.dataset.agentPane))
      );
      await menu(id, /^(Open )?[Tt]erminal here/);
      const shell = await until('Terminal', async () =>
        (
          await page
            .locator('[data-agent-pane]')
            .evaluateAll((l) => l.map((e) => e.dataset.agentPane))
        ).find((x) => !shells.has(x))
      );
      // who takes the keyboard from the terminal, for the message of a failure
      await page.evaluate(() => {
        window.__focus = [];
        const name = (el) =>
          el?.tagName
            ? `${el.tagName}.${String(el.className).slice(0, 40)}|${el.getAttribute('title') ?? el.getAttribute('aria-label') ?? ''}`
            : String(el);
        const started = Date.now();
        for (const type of ['focusin', 'focusout', 'blur'])
          window.addEventListener(
            type,
            (e) =>
              window.__focus.push(
                `${Date.now() - started} ${type} ${name(e.target)} > ${name(document.activeElement)}`
              ),
            true
          );
      });
      await paneOf(shell).first().click();
      await wait(1500);
      const proof = path.join(FX, `shell-${tag}`);
      await page.keyboard.type(`echo $((40+2)) > ${proof}`);
      await page.keyboard.press('Enter');
      await until('Befehl ausgeführt', () => fs.readFileSync(proof, 'utf8').trim() === '42').catch(
        async (error) => {
          const seen = await page.evaluate(() => window.__focus);
          throw new Error(`${error.message}; Fokus: ${JSON.stringify(seen)}`);
        }
      );
      await paneOf(shell)
        .getByRole('button', { name: /^Close/ })
        .first()
        .click();
      await stop(id);
      return `Datei im Editor, Befehl im Terminal ergab 42`;
    },

    async leitung(tag, round) {
      await mode('Agents');
      const id = await newChat('Oh My Pi', `${tag} Leitung`);
      await until('Leitung', () => asked(`${tag} Leitung`));
      await idle(id);
      await menu(id, /^Mark as orchestrator/);
      await until('als Orchestrator markiert', async () => (await find(id))?.orchestrator);
      await idle(id);
      if (round === 2) await cut(3000);
      orkumo(['send', (await find(id)).id, `${tag} Nachricht von außen`]);
      await until('Nachricht angekommen', () =>
        given().some((r) => r.given.some((t) => t.includes(`${tag} Nachricht von außen`)))
      );
      await idle(id);
      const calls = path.join(FX, 'mw.log'); // written by the first call
      const log = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : '');
      const before = log().length;
      await mode('Cockpit');
      // an answer picked in a broken-off run is still in the packet; a click would take it back
      if (!(await page.getByText('Im Antwortpaket').count()))
        await page.getByRole('button', { name: 'ja', exact: true }).first().click();
      await page.getByRole('button', { name: /^Paket senden/ }).click();
      await until('Antwort im Cockpit', () =>
        page.getByText('1 Antwort eingetragen').first().isVisible()
      );
      expect(/cockpit answer/.test(log().slice(before)), 'mw bekam die Antwort nicht');
      await mode('Agents');
      await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
      const panel = page.getByRole('dialog', { name: 'Admin Panel' });
      await panel.waitFor();
      await wait(800);
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'detached', timeout: 3000 });
      const was = await interactive();
      await toggle.click();
      await until('Schalter umgelegt', async () => (await interactive()) !== was);
      await page.reload();
      await until('Schalter nach Neuladen', async () => (await interactive()) !== was);
      await toggle.click();
      await menu(id, /^Remove orchestrator mark/);
      await stop(id);
      return `Rolle, Nachricht, Cockpit-Antwort und Einstellung hielten`;
    },
  };

  // ---- after the restart: what was open and typed before
  let failed = 0;
  if (PHASE === 2 && fs.existsSync(KEEP)) {
    const kept = JSON.parse(fs.readFileSync(KEEP, 'utf8'));
    try {
      await until('Agent nach Neustart', async () => (await find(kept.id))?.sessionId, 60_000);
      await open(kept.id);
      const value = await until('Entwurf nach Neustart', () =>
        chatOf(kept.id).locator('textarea').first().inputValue()
      );
      expect(value === kept.draft, `Entwurf: ${value}`);
      expect((await find(kept.id)).sessionId === kept.sessionId, 'andere Sitzung');
      await sees(kept.id, kept.said);
      expect(await interactive(), 'Schalter „Interactive sessions“ zurückgefallen');
      await toggle.click();
      await page.screenshot({ path: path.join(OUT, 'nach-neustart.png') });
      note(`PASS  Neustart: Fenster, Sitzung, Verlauf, Entwurf und Einstellung sind da`);
      await chatOf(kept.id).locator('textarea').first().fill('');
      await stop(kept.id);
    } catch (error) {
      failed++;
      await page.screenshot({ path: path.join(OUT, 'fehler-neustart.png') });
      note(`FAIL  Neustart: ${error.message}`);
    }
  }

  const names = (process.env.ONLY || Object.keys(flows).join(',')).split(',');
  for (const round of ROUNDS) {
    if (round === 3) {
      // idle claude sessions in panes of this app, until the list names enough
      for (let n = (await agents()).filter((a) => a.pid).length; n < SESSIONS; n++)
        await api('POST', '/orchestrator/panes', {
          harness: 'claude',
          cwd: path.join(FX, 'proj2'),
          prompt: `Nachbar ${n}`,
        });
      await until(
        `${SESSIONS} Sitzungen`,
        async () => (await agents()).filter((a) => a.pid && a.sessionId).length >= SESSIONS,
        240_000
      );
      note(`      ${(await agents()).filter((a) => a.pid).length} laufende Sitzungen`);
    }
    for (const name of names) {
      const tag = `${name}${PHASE}${round}${Date.now() % 1000}`;
      const started = Date.now();
      await startFilm();
      let line;
      try {
        const result = await flows[name](tag, round);
        expect(!errors.length, `Seitenfehler ${errors.join(' | ')}`);
        line = `PASS  Teil ${PHASE}, Runde ${round}, ${name}: ${result}`;
      } catch (error) {
        failed++;
        await page.screenshot({ path: path.join(OUT, `fehler-${PHASE}-${round}-${name}.png`) });
        line = `FAIL  Teil ${PHASE}, Runde ${round}, ${name}: ${error.message.split('\n').slice(0, 3).join(' ')}`;
        errors.length = 0;
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
      }
      await endFilm(`${PHASE}-${round}-${name}`);
      note(`${line} (${Math.round((Date.now() - started) / 1000)} s)`);
    }
  }

  if (PHASE === 1 && !process.env.ONLY) {
    await mode('Agents');
    const id = await newChat('Claude Code', 'bleibt über den Neustart');
    await until('Merksatz', () => asked('bleibt über den Neustart'));
    const { sessionId } = await idle(id);
    await open(id);
    const draft = 'halber Satz vor dem Neustart';
    await chatOf(id).locator('textarea').first().fill(draft);
    if (!(await interactive())) await toggle.click();
    await wait(2500);
    fs.writeFileSync(
      KEEP,
      JSON.stringify({ id, sessionId, draft, said: 'bleibt über den Neustart' })
    );
  }
  note(`SUMME ${failed} fehlgeschlagen`);
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch((error) => {
  note(`ABBRUCH ${error.stack}`);
  process.exit(2);
});
