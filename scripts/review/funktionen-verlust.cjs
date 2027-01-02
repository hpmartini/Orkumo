#!/usr/bin/env node
/* global window, document, PerformanceObserver */
// What gets lost or moves by itself (contract A-164, AC-6): the same steps against the packaged app before
// and after the work. Every line is a measured value and whether it is a loss; the exit code counts losses.
// Usage: PW=<playwright> node scripts/review/funktionen-verlust.cjs <cdpPort> <fixture> <out>
const fs = require('fs');
const path = require('path');
const { chromium } = require(process.env.PW || 'playwright');

const [CDP, FX0, OUT] = process.argv.slice(2);
const FX = fs.realpathSync(FX0);
const API = `http://127.0.0.1:${process.env.ORK_TEST_PORT || 4392}/api`;
fs.mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (fn, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(100)) {
    const value = await Promise.resolve(fn()).catch(() => null);
    if (value) return value;
  }
  return null;
};
const agents = async () => {
  const res = await fetch(`${API}/orchestrator/overview?all=1&text=0`, {
    headers: { connection: 'close' },
  });
  return (await res.json()).agents;
};
const asked = (text) =>
  fs
    .readFileSync(path.join(FX, 'modell.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(JSON.parse)
    .some((r) => r.main && r.given.some((t) => t.includes(text)));

const rows = [];
const row = (what, ok, value) => {
  rows.push({ what, ok: Boolean(ok), value });
  console.log(`${ok ? 'ERHALTEN' : 'VERLOREN'}  ${what}: ${value}`);
};

(async () => {
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`);
  const page = await until(async () => {
    for (const p of browser.contexts().flatMap((c) => c.pages()))
      if (await p.getByRole('group', { name: 'Mode' }).count()) return p;
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  page.setDefaultTimeout(8_000);
  page.on('dialog', (q) => q.accept().catch(() => {}));
  const step = async (what, fn) => {
    try {
      await fn();
    } catch (error) {
      row(what, false, `Schritt nicht möglich: ${error.message.split('\n')[0]}`);
      await page
        .screenshot({ path: path.join(OUT, `verlust-${rows.length}.png`), scale: 'css' })
        .catch(() => {});
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
    }
  };
  const modes = page.getByRole('group', { name: 'Mode' });
  const mode = async (name) => {
    const b = modes.getByRole('button', { name, exact: true });
    if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click();
    await wait(500);
  };
  const reload = async () => {
    await page.reload();
    await modes.waitFor({ timeout: 20_000 });
    await wait(2500);
  };
  const dialog = page.getByRole('dialog').filter({ has: page.getByLabel('Task description') });
  const open = async (kind, harness) => {
    await mode('Agents');
    await page.getByRole('button', { name: /^More: new agent/ }).click();
    await page.getByRole('menuitem', { name: kind }).first().click();
    await dialog.waitFor();
    await wait(300);
    const picker = dialog
      .getByRole('button', { name: /Harness/ })
      .or(dialog.getByRole('combobox', { name: /Harness/ }))
      .first();
    if (!(await picker.innerText()).includes(harness)) {
      await picker.click();
      await page.getByRole('option', { name: harness, exact: true }).click();
    }
    const shown = dialog.locator('button', { hasText: FX });
    const folder = path.join(FX, 'proj');
    if ((await shown.innerText()).trim() !== folder) {
      await shown.click();
      await page.getByPlaceholder('/absolute/path').fill(folder);
      await page.getByRole('button', { name: 'Use path' }).click();
    }
  };
  const start = async (kind, harness, text) => {
    const known = new Set((await agents()).map((a) => a.id));
    await open(kind, harness);
    await dialog.getByLabel('Task description').fill(text);
    await dialog.getByRole('button', { name: /^(Start (chat|agent)|Dispatch and attach)/ }).click();
    return until(
      async () =>
        asked(text) &&
        (await agents()).find(
          (a) => a.pid && a.sessionId && a.displayState !== 'working' && !known.has(a.id)
        ),
      90_000
    );
  };
  const rowOf = (a) => page.locator(`[role="option"][data-session-id="${a.id}"]`).first();
  const menu = async (a, item) => {
    await rowOf(a).click({ button: 'right' });
    await page.getByRole('menuitem', { name: item }).first().click();
  };
  const message = () =>
    page
      .locator('[data-chat-pane]')
      .filter({ visible: true })
      .first()
      .getByRole('textbox', { name: 'Message' });
  const chat = async (a) => {
    await mode('Agents');
    if (!(await page.locator('[data-chat-pane]').filter({ visible: true }).count())) {
      await rowOf(a).dblclick();
      const ui = page
        .getByRole('button', { name: 'UI view', exact: true })
        .filter({ visible: true });
      await until(() => page.locator('[data-agent-pane]').filter({ visible: true }).count());
      if (await ui.count()) await ui.first().click();
    }
    await message().waitFor();
  };

  // ---- Eingaben
  let omp;
  await step('Entwurf im Startdialog nach Escape', async () => {
    await open(/^New chat/, 'Oh My Pi');
    await dialog.getByLabel('Task description').fill('angefangener Auftrag');
    await wait(500);
    await page.keyboard.press('Escape');
    await wait(300);
    if (await dialog.count()) await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^More: new agent/ }).click();
    await page
      .getByRole('menuitem', { name: /^New chat/ })
      .first()
      .click();
    await dialog.waitFor();
    await wait(500);
    const text = await dialog.getByLabel('Task description').inputValue();
    row('Entwurf im Startdialog nach Escape', text === 'angefangener Auftrag', `„${text}“`);
    await dialog.getByLabel('Task description').fill('');
    await page.keyboard.press('Escape');
  });
  await step('Tab eines neuen Chats bleibt', async () => {
    // tabs and panes sampled from the click on, the session list answers late at first
    await page.evaluate(() => {
      window.__tabs = [];
      window.__tabTimer = setInterval(
        () => window.__tabs.push(document.querySelectorAll('[data-agent-pane]').length),
        50
      );
    });
    omp = await start(/^New chat/, 'Oh My Pi', 'Messung eins');
    await wait(4000);
    const seen = await page.evaluate(() => {
      clearInterval(window.__tabTimer);
      return window.__tabs;
    });
    const first = seen.findIndex((n) => n > 0);
    const gone = first < 0 ? -1 : seen.slice(first).filter((n) => n === 0).length;
    row(
      'Tab eines neuen Chats bleibt',
      gone === 0,
      `${gone} von ${seen.length} Proben ohne Fenster`
    );
  });
  await step('Chat-Entwurf nach Neuladen direkt nach dem Start', async () => {
    await chat(omp);
    await message().fill('noch nicht gesendet');
    await wait(800);
    await reload();
    await chat(omp);
    const text = (await until(async () => (await message().inputValue()) || null, 3000)) ?? '';
    row(
      'Chat-Entwurf nach Neuladen direkt nach dem Start',
      text === 'noch nicht gesendet',
      `„${text}“`
    );
  });
  await step('Chat-Entwurf, Auswahl und Fenster über alle Ansichten', async () => {
    await chat(omp);
    await message().fill('noch nicht gesendet');
    await message().evaluate((el) => {
      el.setSelectionRange(5, 10);
      el.__same = true;
    });
    const names = await modes
      .getByRole('button')
      .evaluateAll((l) => l.map((b) => b.getAttribute('aria-label')));
    for (const name of names) await mode(name);
    await mode('Agents');
    await chat(omp);
    const now = await message().evaluate((el) => ({
      text: el.value,
      from: el.selectionStart,
      same: el.__same === true,
    }));
    row(
      'Chat-Entwurf, Auswahl und Fenster über alle Ansichten',
      now.text === 'noch nicht gesendet' && now.from === 5 && now.same,
      `„${now.text}“, Auswahl ab ${now.from}, ${now.same ? 'nicht neu aufgebaut' : 'neu aufgebaut'} (${names.length} Ansichten)`
    );
    await message().fill('');
  });
  // ---- Einstellungen
  await step('Einstellungen nach Neuladen', async () => {
    const group = () => page.getByRole('button', { name: /^Group agents by/ }).first();
    await group().click();
    await page.getByRole('option', { name: 'Directory' }).first().click();
    await wait(1200);
    await reload();
    const text = (await group().innerText()).trim();
    row('Einstellung „Gruppieren“ nach Neuladen', text.includes('Directory'), text);
    await group().click();
    await page.getByRole('option', { name: 'Status' }).first().click();
    const tabs = await page.getByRole('tab').count();
    row('Offene Tabs nach Neuladen', tabs > 0, `${tabs} offen`);
  });

  // ---- Ruhe
  await step('Nichts springt im Leerlauf', async () => {
    await chat(omp);
    await wait(3000);
    await page.evaluate(() => {
      const pane = document.querySelector('[data-chat-pane]');
      window.__ruhe = { shift: 0, moved: [], rebuilt: 0 };
      pane.__same = true;
      window.__ruheObserver = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) window.__ruhe.shift += e.value;
      });
      window.__ruheObserver.observe({ type: 'layout-shift' });
      const at = () =>
        [
          ...document.querySelectorAll(
            '[role="option"][data-session-id], [data-chat-pane], [role="tab"]'
          ),
        ]
          .filter((el) => el.offsetParent)
          .map((el) => Math.round(el.getBoundingClientRect().top * 10) / 10)
          .join();
      let last = at();
      window.__ruheTimer = setInterval(() => {
        const now = at();
        if (now !== last) window.__ruhe.moved.push([last, now]);
        last = now;
        if (!document.querySelector('[data-chat-pane]')?.__same) window.__ruhe.rebuilt++;
      }, 100);
    });
    await wait(30_000);
    const calm = await page.evaluate(() => {
      clearInterval(window.__ruheTimer);
      window.__ruheObserver.disconnect();
      return window.__ruhe;
    });
    row(
      'Nichts springt im Leerlauf (30 s)',
      calm.shift < 0.001 && !calm.moved.length && !calm.rebuilt,
      `Layoutverschiebung ${calm.shift.toFixed(4)}, ${calm.moved.length} Bewegungen, ${calm.rebuilt} Neuaufbauten`
    );
  });

  // ---- Sitzungen
  let claude;
  await step('Sitzung nach /clear', async () => {
    await reload();
    claude = await start(/^New task/, 'Claude Code', 'Messung zwei');
    // its own tab: the one of the other chat stays open behind it
    await rowOf(claude).dblclick();
    await wait(1500);
    const ui = page.getByRole('button', { name: 'UI view', exact: true }).filter({ visible: true });
    if (await ui.count()) await ui.first().click();
    const send = async (text) => {
      await message().fill(text);
      await message().press('ControlOrMeta+Enter');
      if (await until(async () => (await message().inputValue()) === '', 1500)) return;
      await page
        .getByRole('button', { name: 'Send message' })
        .filter({ visible: true })
        .first()
        .click();
    };
    await send('/clear');
    await wait(4000);
    const at = Date.now();
    await send('Nachricht nach dem Leeren');
    const pane = page.locator('[data-chat-pane]').filter({ visible: true }).first();
    const seen = await until(
      () =>
        pane.locator(':not(textarea)').getByText('Nachricht nach dem Leeren').first().isVisible(),
      30_000
    );
    const ms = Date.now() - at;
    row(
      'Nachricht nach /clear erscheint im Chat',
      seen && ms < 2000,
      seen ? `nach ${ms} ms` : 'nicht in 30 s'
    );
  });
  await step('Entwurf in der Vorschau (Peek) nach Schließen', async () => {
    await menu(claude, /^Peek/);
    const box = page.getByLabel('Reply to session').filter({ visible: true }).first();
    await box.fill('halbe Antwort');
    await wait(400);
    await page.keyboard.press('Escape');
    await wait(400);
    if (!(await box.count())) await menu(claude, /^Peek/);
    await wait(500);
    const text = await box.inputValue();
    row('Entwurf in der Vorschau (Peek) nach Schließen', text === 'halbe Antwort', `„${text}“`);
    await box.fill('');
    await page.keyboard.press('Escape');
  });
  await step('Umbenennen kommt an', async () => {
    await menu(claude, /^Rename/);
    await wait(500);
    const box = page.getByRole('dialog', { name: 'Rename session:' }).getByRole('textbox');
    if (await box.count()) {
      await box.fill('Messname');
      await box.press('Enter');
    }
    const done = await until(async () => (await agents()).some((a) => a.name === 'Messname'), 8000);
    row('Umbenennen kommt an', done, done ? 'Name auf dem Server' : 'nichts geschieht');
  });
  await step('Stop beendet den Auftrag trotz offenem Tab', async () => {
    await menu(claude, /^Stop/);
    await wait(500);
    const yes = page.getByRole('dialog').getByRole('button', { name: /^Stop/ });
    if (await yes.count()) await yes.last().click();
    const ended = await until(async () => {
      const a = (await agents()).find((x) => x.id === claude.id);
      return !a || !a.pid;
    }, 15_000);
    await wait(5000);
    const after = (await agents()).find((x) => x.id === claude.id);
    row(
      'Stop beendet den Auftrag trotz offenem Tab',
      ended && !after?.pid,
      after?.pid ? 'läuft weiter oder ist wieder da' : 'beendet und bleibt beendet'
    );
  });

  const lost = rows.filter((r) => !r.ok).length;
  fs.writeFileSync(
    path.join(OUT, 'verlust.txt'),
    `${rows.map((r) => `${r.ok ? 'ERHALTEN' : 'VERLOREN'}  ${r.what}: ${r.value}`).join('\n')}\nSUMME ${rows.length} gemessen, ${lost} verloren\n`
  );
  console.log(`SUMME ${rows.length} gemessen, ${lost} verloren`);
  await browser.close();
  process.exit(lost ? 1 : 0);
})().catch((error) => {
  console.error(error);
  process.exit(2);
});
