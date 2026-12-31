/* global document, window, MutationObserver, requestAnimationFrame, performance, MessageChannel, IntersectionObserver, Event */
// What rebuilds the rows of the UI view or makes it scroll (contract orkumo-ansicht, AC-3/4/5).
// Real Orkumo (ansicht.sh: isolated instance, stub agents), real Chromium. For each trigger, once
// at the end of the log and once scrolled up, it records
//   rows  message rows removed from / added to the log (a rebuilt row is a new node)
//   nodes elements added inside the rows that stayed (a re-created part of a row)
//   blank frames in which the log showed no row
//   run   px scrollTop travelled over all frames (new content, a new width: not all of it is seen)
//   ohneMessung  samples without a painted measurement (fails); verdeckt: frames without the log
//   off   painted frames that showed another place: a gap below the end, another line on top
// and per frame scrollTop, scrollHeight and the first visible line.
// A TCP proxy in front of Vite drops the connections for the "stream dropped" trigger.
// Writes <out>/<label>.json, <label>.md and frame PNGs for a GIF (GIF=1). Exits 1 on any FAIL.
// Usage: PW=<playwright package> node scripts/review/ansicht-e2e.cjs <baseUrl> <fixtureDir> <out> <label>
const { chromium } = require(process.env.PW || 'playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');

const [BASE, FX, OUT, LABEL] = process.argv.slice(2);
fs.mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const LONG = 'long-1';
const only = process.env.ONLY?.split(',');

// ---- the fixture's own controls
const agentsFile = path.join(FX, 'agents.json');
const writeAgents = (json) => {
  fs.writeFileSync(agentsFile, json);
  // what the server watches (agentRefresh.js); the name is a pid no process has
  fs.writeFileSync(
    path.join(FX, 'claude/sessions/999999.json'),
    JSON.stringify({ at: Date.now() })
  );
};
const patchAgent = (patch) => {
  const list = JSON.parse(fs.readFileSync(agentsFile, 'utf8'));
  Object.assign(list[0], patch);
  writeAgents(JSON.stringify(list));
};
const projects = path.join(FX, 'claude/projects');
const transcript = fs
  .readdirSync(projects)
  .flatMap((d) => fs.readdirSync(path.join(projects, d)).map((f) => path.join(projects, d, f)))
  .find((f) => f.includes('5c7a1d2e'));
let sent = 0;
const append = (text) =>
  fs.appendFileSync(
    transcript,
    JSON.stringify({
      sessionId: path.basename(transcript, '.jsonl'),
      timestamp: new Date().toISOString(),
      isSidechain: false,
      type: 'assistant',
      uuid: `new-${++sent}`,
      message: { id: `msg_new_${sent}`, role: 'assistant', content: [{ type: 'text', text }] },
    }) + '\n'
  );

const ask = (text) =>
  fs.appendFileSync(
    transcript,
    JSON.stringify({
      sessionId: path.basename(transcript, '.jsonl'),
      timestamp: new Date().toISOString(),
      isSidechain: false,
      type: 'user',
      uuid: `ask-${++sent}`,
      message: { role: 'user', content: text },
    }) + '\n'
  );

// ---- a proxy whose connections can be cut
const SLOW = Number(process.env.SLOW) || 0;
let slow = false;
const sockets = new Set();
const upstream = new URL(BASE);
const proxy = net.createServer((client) => {
  const server = net.connect(Number(upstream.port), upstream.hostname);
  for (const s of [client, server]) {
    sockets.add(s);
    s.on('error', () => {});
    s.on('close', () => {
      sockets.delete(s);
      client.destroy();
      server.destroy();
    });
  }
  client.pipe(server);
  // SLOW: a line of n KB/s, on which a replay lasts long enough to be filmed
  if (!SLOW) return void server.pipe(client);
  server.on('data', (chunk) => {
    client.write(chunk);
    if (!slow) return;
    server.pause();
    setTimeout(() => server.resume(), chunk.length / SLOW);
  });
});
const cut = () => sockets.forEach((s) => s.destroy());

// ---- in the page: rows by identity, one sample per frame
const install = () => {
  // how often the chat's history was replayed (a `watch` event opens each replay)
  window.__watches = 0;
  const Source = window.EventSource;
  window.EventSource = class extends Source {
    constructor(...args) {
      super(...args);
      this.addEventListener('watch', () => window.__watches++);
    }
  };
  const log = () => document.querySelector('[data-agent-pane="long-1"][data-chat-pane] [role=log]');
  const rowOf = (n) => n.nodeType === 1 && n.closest?.('[data-chat-key]');
  window.__probe = {
    start() {
      const p = {
        watches: window.__watches,
        removed: 0,
        added: 0,
        nodes: 0,
        frames: [],
        hidden: 0,
        on: true,
        t0: performance.now(),
      };
      window.__p = p;
      const known = new WeakSet(document.querySelectorAll('[data-chat-key]'));
      p.kept = [...(log()?.querySelectorAll('[data-chat-key]') ?? [])];
      // the entries themselves: a row holds a whole answer, up to 55 of them
      p.entries = [...(log()?.querySelectorAll('[data-chat-key] p') ?? [])].filter((e) =>
        /^Entry \d+\.\d+:/.test(e.textContent)
      );
      p.mo = new MutationObserver((list) => {
        for (const m of list) {
          for (const n of m.removedNodes)
            if (n.nodeType === 1)
              p.removed += n.matches('[data-chat-key]')
                ? 1
                : n.querySelectorAll('[data-chat-key]').length;
          for (const n of m.addedNodes) {
            if (n.nodeType !== 1) continue;
            const rows = n.matches('[data-chat-key]')
              ? 1
              : n.querySelectorAll('[data-chat-key]').length;
            p.added += rows;
            if (!rows && rowOf(n) && known.has(rowOf(n))) p.nodes++;
          }
        }
      });
      p.mo.observe(document.body, { childList: true, subtree: true });
      // after the frame was painted: a ResizeObserver may still correct the place before that
      const painted = new MessageChannel();
      // The gap as painted: this task may run after React's next commit, whose correction comes with
      // the next frame. An IntersectionObserver measures within the frame, after the ResizeObservers.
      let end = null;
      const io = { seen: null, line: null };
      let mark = null;
      let absent = false; // the log had no box in this frame: the frame shows none of it
      const take = (list) => {
        for (const e of list)
          if (e.target === io.line) mark = e;
          else end = e;
      };
      const watchEnd = () => {
        const el = log();
        const content = el?.querySelector('[data-chat-key]')?.parentElement;
        end = null;
        mark = null;
        io.seen?.disconnect();
        absent = !el?.clientHeight;
        if (!content || !el.clientHeight) return;
        io.seen = new IntersectionObserver((l) => take(l), { root: el });
        io.seen.observe(content);
        // the reader's line of the last frame, measured in this one
        if (io.line?.isConnected) io.seen.observe(io.line);
      };
      const frame = () =>
        requestAnimationFrame(() => {
          watchEnd();
          painted.port2.postMessage(0);
        });
      painted.port1.onmessage = () => {
        if (!p.on) return;
        take(io.seen?.takeRecords() ?? []);
        const el = log();
        // it came in after the frame: what this task reads was not painted, so it is no sample
        if (el?.clientHeight && absent) p.hidden++;
        else if (el?.clientHeight) {
          const read = el.scrollHeight - el.scrollTop - el.clientHeight;
          const at = el.getBoundingClientRect();
          const top = at.top;
          // how far the painted frame differs from what this task reads
          const now = el.querySelector('[data-chat-key]')?.parentElement.getBoundingClientRect();
          const was = end && now && { box: end.boundingClientRect, root: end.rootBounds };
          const low = was ? was.box.bottom - now.bottom - (was.root.bottom - at.bottom) : 0;
          const up = was ? was.box.top - now.top - (was.root.top - at.top) : 0;
          const row = [...el.querySelectorAll('[data-chat-key]')].find(
            (r) => r.getBoundingClientRect().bottom > top
          );
          // the first line on screen: the block whose bottom is below the log's top
          const line =
            row &&
            [...row.querySelectorAll('p, .whitespace-pre-wrap')].find(
              (x) => x.getBoundingClientRect().bottom > top
            );
          // rows came in since the frame was painted: it showed the line where it was measured
          const grown = was && Math.abs(was.box.height - now.height) > 1;
          const seen = grown && mark?.target.isConnected ? mark : null;
          const shown = seen ? seen.target : line;
          const y = seen
            ? seen.boundingClientRect.top - seen.rootBounds.top
            : line
              ? line.getBoundingClientRect().top - top + up
              : null;
          io.line = line ?? null;
          p.frames.push({
            t: Math.round(performance.now() - p.t0),
            top: Math.round(el.scrollTop),
            height: el.scrollHeight,
            gap: Math.round(read + low),
            painted: !!was,
            moved: [Math.round(up), Math.round(low)],
            read: Math.round(read),
            client: el.clientHeight,
            line: shown ? shown.textContent.slice(0, 14) : null,
            y: y === null ? null : Math.round(y),
            rows: el.querySelectorAll('[data-chat-key]').length,
          });
        }
        frame();
      };
      frame();
    },
    stop() {
      const p = window.__p;
      if (!p) throw new Error('the page was reloaded');
      p.on = false;
      p.mo.disconnect();
      return {
        watches: window.__watches - p.watches,
        removed: p.removed,
        added: p.added,
        nodes: p.nodes,
        before: p.kept.length,
        lost: p.kept.filter((r) => !r.isConnected).length,
        entries: p.entries.length,
        entriesLost: p.entries.filter((e) => !e.isConnected).length,
        frames: p.frames,
        hidden: p.hidden,
      };
    },
  };
};

const results = [];
/** Samples without a measurement of the painted frame: they prove nothing, so a run has none */
const unmeasured = (frames) => frames.filter((x) => !x.painted).length;
(async () => {
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  // the app's own page: an init script runs again on a reload, the probe of a run does not
  const base = `http://127.0.0.1:${proxy.address().port}`;
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const p = await context.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.addInitScript(install);
  // CPU=<n>: n times slower, like a machine on which twenty agents run
  const cpu = Number(process.env.CPU) || 1;
  if (cpu > 1)
    await (await context.newCDPSession(p)).send('Emulation.setCPUThrottlingRate', { rate: cpu });
  const pane = p.locator(`[data-agent-pane="${LONG}"][data-chat-pane]`);
  const log = pane.locator('[role=log]').first();
  const rows = () => log.locator('[data-chat-key]');

  let images = 'direkt';
  const held = [];
  await p.route('**/api/agents/images/**', async (route) => {
    if (images === 'spät') await new Promise((r) => held.push(r));
    await route.continue();
  });
  let slowPages = false;
  await p.route('**/history?before=**', async (route) => {
    if (slowPages) await wait(700);
    await route.continue();
  });
  images = 'spät';

  await p.goto(`${base}/agents`);
  const openLong = async () => {
    await p.reload();
    await rows().nth(10).waitFor({ timeout: 60000 });
    await wait(2500);
    await toEnd();
  };
  for (const name of ['Other agent', 'Long log']) {
    await p.getByText(name, { exact: true }).first().waitFor({ timeout: 60000 });
    await p.getByText(name, { exact: true }).first().dblclick();
    await wait(1500);
    const ui = p.getByRole('button', { name: 'UI view', exact: true }).filter({ visible: true });
    if (await ui.count()) await ui.first().click();
    await wait(800);
  }
  await rows().nth(10).waitFor({ timeout: 60000 });
  await wait(2500);
  const entries = await log.evaluate(
    (el) => (el.textContent.match(/Entry \d+\.\d+:/g) ?? []).length
  );
  console.log(`entries in the view: ${entries}`);
  const tab = (name) => p.getByRole('tab', { name: new RegExp(name) }).first();
  const box = pane.locator('textarea').first();

  const wheel = async (dy) => {
    const b = await log.boundingBox();
    await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await p.mouse.wheel(0, dy);
    await wait(1900); // past the reader's own window (READER_MS)
  };
  const toEnd = async () => {
    for (let i = 0; i < 4; i++) {
      const gap = await log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
      if (gap <= 2) return;
      await wheel(gap + 4000);
    }
  };
  const place = async (where) => {
    await toEnd();
    if (where === 'oben') await wheel(-6000);
  };

  const triggers = {
    // first: the images of the last prompts are still held back, they arrive during this run
    'Bild lädt spät': async () => {
      const shown = () =>
        log.evaluate(
          (el) => [...el.querySelectorAll('img')].filter((i) => i.naturalHeight > 0).length
        );
      const before = await shown();
      const waiting = held.length;
      held.splice(0).forEach((r) => r());
      await wait(1500);
      const after = await shown();
      return `Bilder geladen: ${before} > ${after} (zurückgehalten ${waiting})`;
    },
    // a prompt and its answer: two new rows below the others
    'neue Runde': async () => {
      const at = await rows().count();
      ask('What is next?');
      await wait(700);
      append('A first answer to the new prompt. '.repeat(4));
      await wait(900);
      return `Zeilen ${at} > ${await rows().count()}`;
    },
    'neue Nachricht': async () => append('A new entry arrives below the others. '.repeat(6)),
    Statuswechsel: async () => {
      const state = () => pane.locator('[data-pane-state]').first().getAttribute('data-pane-state');
      const seen = [await state()];
      for (const next of ['failed', 'done', 'working']) {
        patchAgent({ state: next });
        await wait(6000);
        seen.push(await state());
      }
      return seen.join(' > ');
    },
    // another pane joins the tab and leaves again: the split tree remounts this one
    'Split auf und zu': async () => {
      await p.keyboard.press('Escape');
      await tab('Long log').hover();
      await p.getByRole('button', { name: /^Split Long log right/ }).click({ timeout: 5000 });
      await wait(2500);
      const panes = await p.locator('[data-chat-pane]').filter({ visible: true }).count();
      // a narrow pane keeps it in its menu
      const own = pane.getByRole('button', { name: /own tab/i }).filter({ visible: true });
      if (await own.count()) await own.first().click();
      else {
        await pane
          .locator('button[aria-haspopup="menu"]')
          .filter({ visible: true })
          .last()
          .click({ timeout: 5000 });
        await p.getByRole('menuitem', { name: /own tab/i }).click({ timeout: 5000 });
      }
      await wait(800);
      await tab('Long log').click();
      return `panes side by side: ${panes}`;
    },
    'Fokus Eingabe und Liste': async () => {
      await box.click();
      await wait(300);
      await p.getByText('Long log', { exact: true }).first().click();
      await wait(300);
      await box.click();
    },
    Fensterwechsel: async () => {
      const other = await context.newPage();
      await other.goto('about:blank');
      await other.bringToFront();
      await p.evaluate(() => window.dispatchEvent(new Event('blur')));
      await wait(1500);
      await p.bringToFront();
      await other.close();
      await p.evaluate(() => window.dispatchEvent(new Event('focus')));
    },
    'Tab weg und zurück': async () => {
      await tab('Other agent').click();
      await wait(1200);
      await tab('Long log').click();
    },
    'Terminal und zurück': async () => {
      await pane.getByRole('button', { name: 'Terminal view', exact: true }).click();
      await wait(1000);
      await p
        .getByRole('button', { name: 'UI view', exact: true })
        .filter({ visible: true })
        .first()
        .click();
    },
    'Modus Issues und zurück': async () => {
      const modes = p.getByRole('group', { name: 'Mode' });
      await modes.getByRole('button', { name: 'Issues', exact: true }).click();
      await wait(1200);
      await modes.getByRole('button', { name: 'Agents', exact: true }).click();
    },
    Fenstergröße: async () => {
      await p.setViewportSize({ width: 1400, height: 760 });
      await wait(600);
      await p.setViewportSize({ width: 1400, height: 900 });
    },
    'Entwurf tippen': async () => {
      await box.click();
      await p.keyboard.type('a draft that stays', { delay: 30 });
      await p.keyboard.press('Shift+Enter');
      await p.keyboard.type('second line', { delay: 30 });
      await wait(300);
      await box.fill('');
    },
    'Einstellung (Eingabetaste)': async () => {
      await p.evaluate(async () => {
        const now = await (await fetch('/api/settings')).json();
        const view = now.agentView ?? now.settings?.agentView ?? {};
        await fetch('/api/settings/agent-view', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            ...view,
            chatSubmitKey: view.chatSubmitKey === 'enter' ? 'mod+enter' : 'enter',
          }),
        });
      });
    },
    'Arbeitsordner gewechselt': async () => {
      const tag = () =>
        pane
          .locator('[data-project-tag]')
          .first()
          .getAttribute('title', { timeout: 2000 })
          .catch(() => null);
      patchAgent({ cwd: path.join(FX, 'proj/src') });
      await wait(6000);
      const listed = await p.evaluate(async () => {
        const d = await (await fetch('/api/agents')).json();
        return d.sessions.find((s) => s.id === 'long-1')?.cwd;
      });
      const seen = path.basename((await tag()) ?? '-');
      patchAgent({ cwd: path.join(FX, 'proj') });
      await wait(6000);
      return `Liste: ${path.basename(listed ?? '-')}, Bereich: ${seen}`;
    },
    'Verbindung abgerissen': async () => {
      cut();
      await wait(5000);
    },
    'Server neu gestartet': async () => {
      execFileSync(path.join(FX, 'server.sh'), { stdio: 'ignore' });
      await wait(14000);
    },
  };

  // the split tree mounts the pane anew: its rows are new nodes, its place must stay
  const remounts = new Set(['Split auf und zu']);
  for (const [name, run] of Object.entries(triggers)) {
    if (only && !only.some((o) => name.includes(o))) continue;
    for (const where of ['unten', 'oben']) {
      await place(where);
      if (name === 'Bild lädt spät' && where === 'oben') {
        // a fresh page: every picture is loading again
        await openLong();
        // the picture of the last prompt but one, still loading, ends 60 px above the reader's top
        const gone = await log.evaluate((el) => {
          const img = [...el.querySelectorAll('img')].at(-1);
          return img.getBoundingClientRect().bottom + 60 - el.getBoundingClientRect().top;
        });
        await wheel(gone);
      }
      const gif = process.env.GIF && name === process.env.GIF;
      const shots = [];
      await p.evaluate(() => window.__probe.start());
      await wait(150);
      let filming = gif;
      slow = true;
      const film = (async () => {
        while (filming) {
          const file = path.join(
            OUT,
            `${LABEL}-${where}-${String(shots.length).padStart(3, '0')}.png`
          );
          await log.screenshot({ path: file, timeout: 3000 }).then(
            () => shots.push(file),
            () => {}
          );
        }
      })();
      let failed = null;
      const wirkung = await run().catch((e) => void (failed = String(e.message).split('\n')[0]));
      await wait(SLOW ? 6000 : 2500);
      slow = false;
      filming = false;
      await film;
      const r = await p.evaluate(() => window.__probe.stop());
      const f = r.frames;
      const first = f[0];
      const last = f.at(-1);
      let run_ = 0;
      let back = 0;
      for (let i = 1; i < f.length; i++) {
        // the content's travel past the reader: a new end is one step down, a run goes back and forth
        const d = f[i].top - f[i - 1].top;
        run_ += Math.abs(d);
        if (d < 0) back += -d;
      }
      const same = first && last && first.line === last.line && Math.abs(first.y - last.y) <= 2;
      // frames that showed another place: at the end any gap below, scrolled up another line on top.
      // A split pane is half as wide: its line rewraps, the top of its paragraph may shift by lines
      const slack = remounts.has(name) ? 60 : 2;
      const off = f.filter((x) =>
        where === 'unten' ? x.gap > 2 : x.line !== first.line || Math.abs(x.y - first.y) > slack
      ).length;
      const lines = new Set(f.map((x) => x.line)).size;
      const full = f.every((x) => x.rows >= r.before);
      const ok =
        !failed &&
        (r.lost + r.entriesLost === 0 || remounts.has(name)) &&
        full &&
        off === 0 &&
        unmeasured(f) === 0;
      const row = {
        trigger: name,
        stand: where,
        ok,
        failed,
        wirkung: wirkung ?? null,
        neuEingespielt: r.watches,
        zeilen: r.before,
        neuGebaut: r.lost,
        einträge: r.entries,
        einträgeNeu: r.entriesLost,
        entfernt: r.removed,
        eingefügt: r.added,
        teile: r.nodes,
        leereBilder: f.filter((x) => x.rows === 0).length,
        lauf: run_,
        zurück: back,
        abstandEnde: last?.gap,
        zeileGleich: same,
        falscheBilder: off,
        obersteZeilen: lines,
        bilder: f.length,
        ohneMessung: unmeasured(f),
        verdeckt: r.hidden,
      };
      results.push({ ...row, frames: f });
      console.log(JSON.stringify(row));
    }
  }

  // AC-5: older turns go in front of the reader's line; they stand near the top, the page comes late
  if (!only || only.some((o) => 'Ältere Seite'.includes(o))) {
    slowPages = true;
    await toEnd();
    const b = await log.boundingBox();
    await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    const before = await rows().count();
    // up to 250 px below the top: the page loads from 400 px on
    await p.mouse.wheel(0, -((await log.evaluate((el) => el.scrollTop)) - 250));
    await wait(350);
    await p.evaluate(() => window.__probe.start());
    await wait(3500);
    const r = await p.evaluate(() => window.__probe.stop());
    const f = r.frames;
    const ys = f.filter((x) => x.line === f[0].line).map((x) => x.y);
    const row = {
      trigger: 'Ältere Seite geladen',
      stand: 'oben',
      ok:
        r.lost + r.entriesLost === 0 &&
        unmeasured(f) === 0 &&
        f.at(-1).rows > before &&
        ys.length === f.length &&
        Math.max(...ys) - Math.min(...ys) <= 2,
      failed: null,
      wirkung: `Zeilen ${before} > ${f.at(-1).rows}, Leserzeile ${f[0].line} bei y ${Math.min(...ys)}..${Math.max(...ys)}, ${f.length - ys.length} Bilder ohne sie`,
      neuEingespielt: r.watches,
      zeilen: r.before,
      neuGebaut: r.lost,
      einträge: r.entries,
      einträgeNeu: r.entriesLost,
      eingefügt: r.added,
      teile: r.nodes,
      leereBilder: f.filter((x) => x.rows === 0).length,
      lauf: 0,
      abstandEnde: f.at(-1).gap,
      zeileGleich: f[0].line === f.at(-1).line,
      falscheBilder: f.length - ys.length,
      obersteZeilen: new Set(f.map((x) => x.line)).size,
      bilder: f.length,
      ohneMessung: unmeasured(f),
      verdeckt: r.hidden,
    };
    results.push({ ...row, frames: f });
    console.log(JSON.stringify(row));
  }

  const cols = [
    'trigger',
    'stand',
    'neuEingespielt',
    'zeilen',
    'neuGebaut',
    'einträge',
    'einträgeNeu',
    'eingefügt',
    'teile',
    'leereBilder',
    'lauf',
    'obersteZeilen',
    'falscheBilder',
    'bilder',
    'ohneMessung',
    'verdeckt',
    'wirkung',
    'ok',
  ];
  fs.writeFileSync(
    path.join(OUT, `${LABEL}.md`),
    [
      `# Ansicht, ${LABEL} (${entries} Einträge in der Ansicht)`,
      '',
      `| ${cols.join(' | ')} |`,
      `| ${cols.map(() => '---').join(' | ')} |`,
      ...results.map((r) => `| ${cols.map((c) => String(r[c])).join(' | ')} |`),
      '',
    ].join('\n')
  );
  // the place in every painted frame, small enough to keep as evidence
  fs.writeFileSync(
    path.join(OUT, `${LABEL}.csv`),
    ['auslöser;stand;ms;scrollTop;abstandEnde;obersteZeile;y;zeilen;gezeichnetGemessen']
      .concat(
        results.flatMap((r) =>
          r.frames.map((x) =>
            [r.trigger, r.stand, x.t, x.top, x.gap, x.line, x.y, x.rows, x.painted ? 1 : 0].join(
              ';'
            )
          )
        )
      )
      .join('\n') + '\n'
  );
  fs.writeFileSync(path.join(OUT, `${LABEL}.json`), JSON.stringify({ entries, results, errors }));
  console.log(`page errors: ${errors.length}`, errors.slice(0, 5));
  await browser.close();
  proxy.close();
  const fails = results.filter((r) => !r.ok).length;
  console.log(`${results.length - fails} PASS, ${fails} FAIL`);
  process.exit(fails || entries < 1000 ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
