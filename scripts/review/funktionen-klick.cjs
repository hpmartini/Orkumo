#!/usr/bin/env node
/* global window, document, innerWidth */
// Every single function of the packaged app by click or key, one proof each (contract A-164, AC-1/AC-2).
// The five whole workflows are in funktionen-ablaeufe.cjs, crashes in funktionen-absturz.cjs; this one
// covers what those do not touch. Fixture: real claude and omp with the model stub, GitHub stub.
// Usage: PW=<playwright> node scripts/review/funktionen-klick.cjs <cdpPort> <fixture> <out>   ONLY=<part of a name>
const fs = require('fs');
const path = require('path');
const { chromium } = require(process.env.PW || 'playwright');

const [CDP, FX0, OUT] = process.argv.slice(2);
const FX = fs.realpathSync(FX0);
const API = `http://127.0.0.1:${process.env.ORK_TEST_PORT || 4392}/api`;
fs.mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const expect = (ok, what) => {
  if (!ok) throw new Error(what);
};
const until = async (what, fn, ms = 20_000) => {
  let last;
  for (const end = Date.now() + ms; Date.now() < end; await wait(250)) {
    last = await Promise.resolve(fn()).catch((error) => void (last = error.message));
    if (last) return last;
  }
  throw new Error(`nicht eingetreten: ${what}`);
};
const api = async (method, route, body) => {
  const res = await fetch(API + route, {
    method,
    headers: { 'content-type': 'application/json', connection: 'close' },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${route}: ${res.status} ${await res.text()}`);
  return res.json();
};
const agents = async () => (await api('GET', '/orchestrator/overview?all=1&text=0')).agents;
const github = () => {
  const file = path.join(FX, 'github.json'); // the stub writes it with the first change
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { issues: [] };
};
const asked = (text) =>
  fs
    .readFileSync(path.join(FX, 'modell.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(JSON.parse)
    .some((r) => r.main && r.given.some((t) => t.includes(text)));

(async () => {
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`);
  const page = await until('App-Fenster', async () => {
    for (const p of browser.contexts().flatMap((c) => c.pages()))
      if (await p.getByRole('group', { name: 'Mode' }).count()) return p;
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  page.setDefaultTimeout(8_000);
  page.on('dialog', (question) => question.accept().catch(() => {}));
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  const button = (name, root = page) => root.getByRole('button', { name, exact: true }).first();
  const mode = async (name) => {
    const b = page.getByRole('group', { name: 'Mode' }).getByRole('button', { name, exact: true });
    if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click();
    await wait(400);
  };
  const shows = (text, root = page) =>
    until(`„${text}“ sichtbar`, () =>
      root.getByText(text, { exact: false }).filter({ visible: true }).first().isVisible()
    );
  const hash = (part) => until(`Adresse ${part}`, () => page.url().includes(part));
  const dialog = page.getByRole('dialog').filter({ has: page.getByLabel('Task description') });
  const rowOf = (a) => page.locator(`[role="option"][data-session-id="${a.id}"]`).first();
  // The list sorts by attention: while an agent works its row may change places
  const settled = async (a) => {
    await until(`${a.id} ruht`, async () => {
      const now = (await agents()).find((x) => x.id === a.id);
      return now && now.displayState !== 'working';
    });
    await wait(1500);
  };
  const menu = async (a, item) => {
    await rowOf(a).click({ button: 'right' });
    await page.getByRole('menuitem', { name: item }).first().click();
  };
  const start = async (kind, harness, text) => {
    const known = new Set((await agents()).map((a) => a.id));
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
    const folder = path.join(FX, 'proj');
    const shown = dialog.locator('button', { hasText: FX });
    if ((await shown.innerText()).trim() !== folder) {
      await shown.click();
      await page.getByPlaceholder('/absolute/path').fill(folder);
      await page.getByRole('button', { name: 'Use path' }).click();
    }
    await dialog.getByLabel('Task description').fill(text);
    await dialog.getByRole('button', { name: /^(Start (chat|agent)|Dispatch and attach)/ }).click();
    return until(
      `Agent „${text}“`,
      async () =>
        (await asked(text)) &&
        (await agents()).find(
          (a) => a.pid && a.sessionId && a.displayState !== 'working' && !known.has(a.id)
        ),
      90_000
    );
  };

  let claude;
  let omp;
  const checks = {
    // ---- Agenten
    'Agenten: Hintergrund-Auftrag mit Claude Code starten': async () => {
      claude = await start(/^New task/, 'Claude Code', 'Klickprobe eins');
      await shows('Klickprobe eins');
      return claude.id;
    },
    'Agenten: Chat mit Oh My Pi starten': async () => {
      omp = await start(/^New chat/, 'Oh My Pi', 'Klickprobe zwei');
      return omp.id;
    },
    'Agenten: kurz ansehen und antworten (Peek)': async () => {
      await menu(claude, /^Peek/);
      await page
        .getByLabel('Reply to session')
        .filter({ visible: true })
        .first()
        .fill('Antwort aus der Vorschau');
      await page.getByLabel('Reply to session').filter({ visible: true }).first().press('Enter');
      await until('Antwort beim Agenten', () => asked('Antwort aus der Vorschau'), 40_000);
      await page.keyboard.press('Escape');
      await settled(claude);
    },
    'Agenten: umbenennen': async () => {
      await menu(claude, /^Rename/);
      const name = page.getByRole('dialog', { name: 'Rename session:' }).getByRole('textbox');
      await name.fill('Zahlenprüfer');
      await name.press('Enter');
      await until('neuer Name auf dem Server', async () =>
        (await agents()).some((a) => a.name === 'Zahlenprüfer')
      );
      await shows('Zahlenprüfer', rowOf(claude));
    },
    'Agenten: Favorit setzen und lösen': async () => {
      await menu(claude, /^Add to favorites/);
      await shows('Favorites');
      await menu(claude, /^Remove from favorites/);
    },
    'Agenten: anheften (läuft im Leerlauf weiter)': async () => {
      await menu(claude, /^Pin/);
      await shows('Pinned');
      // the row moves into its group: click once it stands still
      let at = '';
      await until('Zeile steht', async () => {
        const before = at;
        at = JSON.stringify(await rowOf(claude).boundingBox());
        await wait(700);
        return at === before;
      });
      await rowOf(claude).click({ button: 'right' });
      await page
        .getByRole('menuitem', { name: /^Unpin/ })
        .first()
        .click();
    },
    'Agenten: Session-ID kopieren': async () => {
      await menu(claude, /^Copy session id/);
      await shows('copied');
    },
    'Agenten: suchen in Sitzungen und Verläufen': async () => {
      await page.keyboard.press('ControlOrMeta+k');
      const box = page.getByLabel('Search everywhere').locator('visible=true').last();
      await box.fill('Klickprobe zwei');
      await until('Treffer', () =>
        page.getByRole('listbox', { name: 'Results' }).getByRole('option').first().isVisible()
      );
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
    },
    'Agenten: nach Projekt gruppieren': async () => {
      const grouped = async (by) => {
        await page
          .getByRole('button', { name: /^Group agents by/ })
          .first()
          .click();
        await page
          .getByRole('menuitemradio', { name: by })
          .or(page.getByRole('option', { name: by }))
          .first()
          .click();
        await wait(500);
      };
      await grouped('Project');
      await shows('Zahlenprüfer', rowOf(claude));
      await grouped('Status');
    },
    'Agenten: Tastenkürzel-Übersicht': async () => {
      await button('More actions').click();
      await page
        .getByRole('menuitem', { name: /shortcuts/i })
        .first()
        .click();
      await shows('Dispatch and attach immediately');
      await page.keyboard.press('Escape');
    },
    'Agenten: Einstellungen der Ansicht': async () => {
      await button('More actions').click();
      await page
        .getByRole('menuitem', { name: /settings/i })
        .first()
        .click();
      await shows('Agent view settings');
      await wait(300);
      await page.keyboard.press('Escape');
    },
    'Agenten: falsche Cloud-Adresse wird erklärt': async () => {
      const box = page.getByPlaceholder('Cloud session ID or claude.ai/code URL');
      await box.fill('https://example.org/x');
      await button('Open').click();
      await shows('claude.ai/code');
      await box.fill('');
      await until(
        'Hinweis weg',
        async () => !(await page.getByText('Only https://claude.ai/code/').count())
      );
    },
    'Terminal: Ansicht wechseln und Tastatureingabe': async () => {
      await rowOf(claude).dblclick();
      const pane = page.locator('[data-agent-pane]').filter({ visible: true }).first();
      await pane.waitFor();
      await wait(1000);
      // there and back, whichever the pane opened with
      const names = ['UI view', 'Terminal view'];
      if (await button('Terminal view', pane).count()) names.shift();
      for (const name of names) {
        await button(
          name,
          page.locator('[data-agent-pane]').filter({ visible: true }).first()
        ).click();
        await wait(800);
      }
      await wait(700);
      await page.keyboard.type('Eingabe am Terminal');
      await wait(300);
      await page.keyboard.press('Enter');
      await until('Terminaleingabe beim Agenten', () => asked('Eingabe am Terminal'), 40_000);
    },
    'Chat: Modell und Aufwand wählbar': async () => {
      const pane = page.locator('[data-agent-pane]').filter({ visible: true }).first();
      const ui = button('UI view', pane);
      if (await ui.count()) await ui.click();
      await page
        .getByRole('button', { name: /claude-opus-5-6/ })
        .filter({ visible: true })
        .first()
        .click();
      await until('Auswahl', () =>
        page
          .getByText(/effort|medium|high/i)
          .nth(1)
          .isVisible()
      );
      await page.keyboard.press('Escape');
    },
    'Chat: Nebenfrage (BTW) öffnet': async () => {
      await page.getByRole('button', { name: /BTW/ }).filter({ visible: true }).first().click();
      await wait(600);
      await page.keyboard.press('Escape');
    },
    'Browser-Tab öffnen und Seite laden': async () => {
      await button('New browser tab').click();
      const box = page
        .getByPlaceholder('Type an address and press Enter')
        .filter({ visible: true });
      const field = page
        .getByLabel('URL', { exact: true })
        .filter({ visible: true })
        .or(box)
        .first();
      await field.fill(`http://127.0.0.1:${process.env.ORK_TEST_PORT || 4392}/api/health`);
      await field.press('Enter');
      await until('Seite im Browser-Tab', async () => {
        // A native view: a page of its own for the debugger, not part of the window
        const shown = browser.contexts().flatMap((c) => c.pages());
        const view = shown.find((p) => p.url().endsWith('/api/health'));
        return view && (await view.evaluate(() => document.body.innerText)).includes('ok');
      });
      const view = browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => p.url().endsWith('/api/health'));
      await button('Switch to Mobile viewport').click();
      await until(
        'Breite eines Telefons',
        async () => (await view.evaluate(() => innerWidth)) < 480
      );
      await button('Switch to Desktop viewport').click();
      // the developer tools of the page, in a window of their own
      await page
        .getByTitle(/console|devtools|developer tools/i)
        .filter({ visible: true })
        .first()
        .click();
      const tools = await until('Entwicklerwerkzeuge', () =>
        browser
          .contexts()
          .flatMap((c) => c.pages())
          .find((p) => p.url().startsWith('devtools://'))
      );
      await tools.close().catch(() => {});
      await button('Close browser').click();
      await until(
        'Tab zu',
        async () => !(await page.getByRole('tab', { name: /127\.0\.0\.1/ }).count())
      );
    },
    'Meldung und Titelzähler, wenn ein Agent wartet': async () => {
      await mode('Agents');
      await rowOf(omp).dblclick();
      await page.evaluate(() => {
        window.__titles = new Set();
        window.__toasts = '';
        window.__watch = setInterval(() => {
          window.__titles.add(document.title);
          if (/is waiting for you/.test(document.body.innerText)) window.__toasts = 'ja';
        }, 100);
      });
      await menu(claude, /^Peek/);
      const reply = page.getByLabel('Reply to session').filter({ visible: true }).first();
      await reply.fill('/model'); // opens a choice the agent waits with
      await reply.press('Enter');
      await page.keyboard.press('Escape');
      await shows('waiting for you');
      await wait(3000);
      const seen = await page.evaluate(() => {
        clearInterval(window.__watch);
        return { titles: [...window.__titles], toast: window.__toasts };
      });
      expect(
        seen.titles.some((t) => /1/.test(t)),
        `Titel: ${seen.titles.join(' | ')}`
      );
      expect(seen.toast, 'keine Meldung in der App');
      return seen.titles.at(-1);
    },
    'Agenten: neu starten (Respawn)': async () => {
      const before = (await agents()).find((a) => a.id === claude.id).pid;
      await menu(claude, /^Respawn/);
      await until(
        'neuer Prozess',
        async () => {
          const now = (await agents()).find((a) => a.id === claude.id);
          return now?.pid && now.pid !== before;
        },
        40_000
      );
    },
    'General Director: Dialog': async () => {
      await button('Open General Director').click();
      await wait(600);
      expect(await page.getByRole('dialog').count(), 'kein Dialog');
      await page.keyboard.press('Escape');
    },
    // ---- Übersicht
    'Übersicht: Lage, Sitzungen, Verbrauch, Rechner': async () => {
      await button('Open dashboard').click();
      await hash('dashboard');
      await shows('Zahlenprüfer');
      for (const text of ['Running', 'Needs input', 'Usage', 'Tool versions']) await shows(text);
    },
    'Verbrauch: Zeitraum und Anbieter': async () => {
      await button('Open usage details').click();
      await hash('usage');
      await button('Last 30 days')
        .or(page.getByRole('radio', { name: 'Last 30 days' }))
        .first()
        .click();
      await shows('Claude Code');
      await button('Back').click();
    },
    // ---- Board und Issues
    'Board: Karten filtern': async () => {
      await mode('Board');
      await page.getByLabel('Filter board').fill('README');
      await until(
        'nur eine Karte',
        async () =>
          !(await page.getByText('Alte Skripte entfernen').filter({ visible: true }).count())
      );
      await page.getByLabel('Filter board').fill('');
    },
    'Board: Status ändern': async () => {
      await page.getByText('README ergänzen').first().click();
      const panel = page.getByLabel('Issue details');
      // Pills for few options, a menu for many
      const pill = panel.getByRole('radio', { name: 'Ready', exact: true });
      const list = panel.getByRole('button', { name: /^Status/ });
      await pill.or(list).first().waitFor();
      if (await pill.count()) await pill.click();
      else {
        await list.click();
        await page.getByRole('option', { name: 'Ready' }).first().click();
      }
      await until('Status bei GitHub', () =>
        github().issues.some((i) => i.number === 2 && i.status === 'st-1')
      );
    },
    'Board: Kommentar schreiben': async () => {
      const panel = page.getByLabel('Issue details');
      await panel.locator('textarea').last().fill('Kommentar aus Orkumo');
      await panel.locator('textarea').last().press('ControlOrMeta+Enter');
      await until('Kommentar bei GitHub', () =>
        JSON.stringify(github()).includes('Kommentar aus Orkumo')
      );
      await page.keyboard.press('Escape');
    },
    'Board: Issue anlegen': async () => {
      await button('New issue in Backlog').click();
      const form = page.getByRole('dialog').last();
      await form.getByLabel(/Title/).first().fill('Neues Issue per Klick');
      await form
        .getByRole('button', { name: /Create/ })
        .first()
        .click();
      await until('Issue bei GitHub', () =>
        JSON.stringify(github()).includes('Neues Issue per Klick')
      );
      await shows('Neues Issue per Klick');
    },
    'Board: Karte ziehen': async () => {
      await page.keyboard.press('Escape');
      const card = page.locator('[draggable="true"]').filter({ hasText: 'Neues Issue per Klick' });
      await card
        .first()
        .dragTo(page.locator('[draggable="true"]').filter({ hasText: 'README ergänzen' }).first());
      await until('neuer Status bei GitHub', () =>
        github().issues.some((i) => i.number === 4 && i.status === 'st-1')
      );
    },
    'Issues: suchen und öffnen': async () => {
      await mode('Issues');
      await page.getByLabel('Search issues').fill('Skripte');
      await page
        .getByRole('button', { name: /Alte Skripte entfernen/ })
        .first()
        .click();
      await shows('Updated');
      await page.keyboard.press('Escape');
      await page.getByLabel('Search issues').fill('');
    },
    // ---- weitere Ansichten
    'Code: Projektordner wählen': async () => {
      await mode('Code');
      await page
        .getByRole('button', { name: /^Folder/ })
        .first()
        .click();
      await page.getByText('proj2', { exact: true }).filter({ visible: true }).last().click();
      await shows('proj2');
      await until(
        'Editor',
        () => page.frames().some((f) => /folder=.*proj2/.test(f.url())),
        60_000
      );
    },
    'Code: der Editor im Hintergrund nimmt die Tastatur nicht': async () => {
      await mode('Agents');
      const box = page.getByPlaceholder('Cloud session ID or claude.ai/code URL');
      await box.click();
      // VS Code calls this when it finishes loading, whatever view is shown then
      await page
        .frames()
        .find((f) => /folder=/.test(f.url()))
        .evaluate(() => window.focus());
      await wait(300);
      await page.keyboard.type('bleibt hier');
      expect((await box.inputValue()) === 'bleibt hier', `im Feld: „${await box.inputValue()}“`);
      await box.fill('');
    },
    'Workflows: Ablauf ansehen': async () => {
      await mode('Workflows');
      await shows('Implementation /goal');
      await button('Refresh').click();
    },
    'Agentenkarte zeigt die Agenten': async () => {
      await mode('Agent map');
      await shows('Zahlenprüfer');
    },
    'Cockpit-Leiste neben der Arbeit': async () => {
      await mode('Agents');
      await button('Cockpit').click();
      await shows('Beleg ansehen');
      await button('Cockpit').click();
    },
    // ---- Tastatur und Einstellungen
    'Befehlspalette: per Tastatur zu einer Ansicht': async () => {
      await page.keyboard.press('ControlOrMeta+p');
      await page.getByLabel('Search commands').fill('open usage');
      await page.keyboard.press('Enter');
      await hash('usage');
    },
    'Ansichten per Strg+Ziffer': async () => {
      await page.keyboard.press('Control+1');
      await hash('agents');
    },
    'Einstellungen: Projektordner hinzufügen und entfernen': async () => {
      const extra = path.join(FX, 'weiteres');
      fs.mkdirSync(path.join(extra, 'drin'), { recursive: true });
      await button('Settings').click();
      const panel = page.getByRole('dialog', { name: 'Admin Panel' });
      await panel.getByPlaceholder('/Users/you/PROJECTS').fill(extra);
      await panel.getByRole('button', { name: 'Add', exact: true }).click();
      await until('Ordner gespeichert', async () =>
        JSON.stringify(await api('GET', '/config')).includes('weiteres')
      );
      await panel
        .getByLabel(`Edit ${extra}`)
        .locator('xpath=following-sibling::button[@title="Remove directory"]')
        .click();
      await until(
        'Ordner entfernt',
        async () => !JSON.stringify(await api('GET', '/config')).includes('weiteres')
      );
    },
    'Einstellungen: ungültiger Ordner wird erklärt': async () => {
      const panel = page.getByRole('dialog', { name: 'Admin Panel' });
      await panel.getByPlaceholder('/Users/you/PROJECTS').fill('/gibt/es/nicht');
      await panel.getByRole('button', { name: 'Add', exact: true }).click();
      await until('Meldung', () =>
        panel
          .getByText(/not exist|not found|invalid|no such/i)
          .first()
          .isVisible()
      );
      await panel.getByPlaceholder('/Users/you/PROJECTS').fill('');
    },
    'Einstellungen: installierte Editoren': async () => {
      const panel = page.getByRole('dialog', { name: 'Admin Panel' });
      await panel
        .getByText(/Visual Studio Code|VS Code|Cursor/)
        .first()
        .scrollIntoViewIfNeeded();
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'detached' });
    },
    // ---- Kontext: von einem Ding zum zugehörigen anderen
    'Kontext: Agent legt einen Pull Request an, Liste nennt ihn': async () => {
      await mode('Agents');
      await menu(claude, /^Peek/);
      const reply = page.getByLabel('Reply to session').filter({ visible: true }).first();
      await reply.fill(
        "RUN<git checkout -q -b klick && gh pr create --title 'Per Klick geprüft' --body 'Closes #1' --head klick>"
      );
      await reply.press('Enter');
      await page.keyboard.press('Escape');
      await until('Pull Request', () => github().pulls?.some((p) => p.head === 'klick'), 40_000);
      await settled(claude);
      await mode('Pull Requests');
      await until(
        'in der Liste',
        () => page.getByText('Per Klick geprüft').filter({ visible: true }).first().isVisible(),
        40_000
      );
    },
    'Kontext: Pull Request → Agent': async () => {
      await page.getByTitle('Select this agent').filter({ visible: true }).first().click();
      await hash('agents');
      await until(
        'Agent gewählt',
        async () => (await rowOf(claude).getAttribute('aria-selected')) === 'true'
      );
    },
    'Kontext: Pull Request → Code': async () => {
      await mode('Pull Requests');
      await page
        .getByTitle(/^Open the branch in Code mode/)
        .filter({ visible: true })
        .first()
        .click();
      await hash('code');
      await until(
        'Ordner im Editor',
        () => page.frames().some((f) => /folder=.*proj(&|$)/.test(f.url())),
        60_000
      );
    },
    'Kontext: Pull Request neben der Liste öffnen': async () => {
      await mode('Pull Requests');
      await page.getByTitle('Open next to the list').filter({ visible: true }).first().click();
      const field = page.getByLabel('URL', { exact: true }).filter({ visible: true }).first();
      await until('Adresse', async () => /pull\/\d+/.test(await field.inputValue()));
      await button('Close browser').click();
    },
    'Kontext: Agent → Board': async () => {
      await mode('Agents');
      await menu(claude, /^Show on Board/);
      await hash('board');
      // the pull request is a minute old at most: the board reads GitHub once a minute
      await page.getByRole('button', { name: /^Beispiel/ }).click();
      await shows('Antwort auf die große Frage prüfen');
    },
    'Kontext: Agent → Workflows': async () => {
      await mode('Agents');
      const entry = page.getByRole('menuitem', { name: /^Show Workflows/ });
      // linked by its pull request alone: nothing to show there, so nothing to click
      await rowOf(claude).click({ button: 'right' });
      expect(await entry.isDisabled(), 'ohne Workflow anklickbar');
      await page.keyboard.press('Escape');
      // what the workflow provider writes on the issue when it starts an agent
      const { sessionId } = (await agents()).find((a) => a.id === claude.id);
      // (only the board owner's comments count)
      const { source } = await (await fetch(`${API}/board/items`)).json();
      const file = path.join(FX, 'github.json');
      const db = JSON.parse(fs.readFileSync(file, 'utf8'));
      db.issues
        .find((i) => i.title === 'README ergänzen')
        .comments.push({
          body: `Abgeholt\n\n<!-- mw-board:start session=${sessionId} mode=default dynamic=on delegate=off review=off -->`,
          createdAt: new Date().toISOString(),
          author: { login: source.owner },
        });
      db.stamp = new Date().toISOString(); // the board reads anew only after a change
      fs.writeFileSync(file, JSON.stringify(db));
      await mode('Board');
      await page
        .getByTitle(/Reload from GitHub$/)
        .filter({ visible: true })
        .click();
      await wait(1500);
      await page.reload();
      await mode('Agents');
      await rowOf(claude).click({ button: 'right' });
      await until('mit Workflow anklickbar', () => entry.isEnabled());
      await entry.click();
      await hash('workflows');
      await shows('README ergänzen');
    },
    'Kontext: Agent → Code': async () => {
      await mode('Agents');
      await menu(claude, /^Open in Code/);
      await hash('code');
    },
    'Kontext: Link aus einer Sitzung öffnet daneben': async () => {
      await mode('Agents');
      await rowOf(omp).dblclick();
      const pane = page.locator('[data-chat-pane]').filter({ visible: true }).first();
      const link = `http://127.0.0.1:${process.env.ORK_TEST_PORT || 4392}/api/health`;
      await pane.getByRole('textbox', { name: 'Message' }).fill(`bitte SAGE<siehe ${link}>`);
      await pane.getByRole('button', { name: 'Send message' }).click();
      await pane.getByRole('link', { name: link }).last().click();
      await until('Seite daneben', () =>
        browser
          .contexts()
          .flatMap((c) => c.pages())
          .some((p) => p.url() === link)
      );
      expect(await pane.isVisible(), 'der Chat ist nicht mehr zu sehen');
      await button('Close browser').click();
    },
    // ---- Schutz und Fehler
    'Schutz: gefährliche Schalter und fremde Ordner abgelehnt': async () => {
      const refuse = async (body) => {
        const res = await fetch(`${API}/agents/dispatch`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ prompt: 'darf nicht starten', ...body }),
        });
        return `${res.status} ${await res.text()}`;
      };
      const flag = await refuse({ cwd: path.join(FX, 'proj'), skipPermissions: true });
      expect(/^4.*disabled on this server/.test(flag), `Schalter: ${flag}`);
      const folder = await refuse({ cwd: '/Users/Shared' });
      expect(/^4/.test(folder), `Ordner: ${folder}`);
      expect(!asked('darf nicht starten'), 'der Agent lief trotzdem');
    },
    'Fehler: Server nicht erreichbar, Board und Issues sagen es': async () => {
      const cdp = await page.context().newCDPSession(page);
      const offline = (value) =>
        cdp.send('Network.emulateNetworkConditions', {
          offline: value,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: -1,
        });
      await cdp.send('Network.enable');
      await mode('Issues');
      await offline(true);
      try {
        await button('Refresh issues').click();
        await shows('the Orkumo server does not answer');
        await picture('offline-issues.png');
      } finally {
        await offline(false);
      }
      await button('Refresh issues').click();
      await until(
        'Fehler weg',
        async () => !(await page.getByText('does not answer').filter({ visible: true }).count())
      );
      // the board keeps its cards, names the reason and recovers with the same button
      await mode('Board');
      const reload = page.getByTitle(/Reload from GitHub$/).filter({ visible: true });
      const failed = page.getByText('Refresh failed').filter({ visible: true });
      const card = page.getByText('Antwort auf die große Frage prüfen').first();
      await card.waitFor();
      await offline(true);
      try {
        await reload.click();
        await failed.waitFor();
        const why = await failed.getAttribute('title');
        expect(/the Orkumo server does not answer/.test(why), `Board nennt: ${why}`);
        expect(await card.isVisible(), 'die Karten sind weg');
        await picture('offline-board.png');
      } finally {
        await offline(false);
      }
      await reload.click();
      await failed.waitFor({ state: 'detached' });
      expect(await card.isVisible(), 'die Karten kamen nicht wieder');
    },
    'Start: das Fenster kommt auch, wenn der Schriftserver nicht antwortet': async () => {
      const hang = (route) => void route; // never answered, like a dead connection
      await page.route('https://fonts.googleapis.com/**', hang);
      try {
        await page.reload({ waitUntil: 'commit' });
        await page.getByRole('group', { name: 'Mode' }).waitFor({ timeout: 10_000 });
      } finally {
        await page.unroute('https://fonts.googleapis.com/**', hang);
        await page.reload();
        await page.getByRole('group', { name: 'Mode' }).waitFor();
      }
    },
    // ---- übrige Bedienelemente
    'Cluster: Rechner, Agenten, zurück zu den Tabs': async () => {
      await mode('Cluster');
      await shows('this machine');
      await button('View agents').click();
      await shows('Zahlenprüfer');
    },
    'Agenten: filtern, umkehren, falten': async () => {
      await mode('Agents');
      await button('Show filters').click();
      await wait(400);
      await page.keyboard.press('Escape');
      await button('Collapse all groups').click();
      await until(
        'gefaltet',
        async () =>
          !(await rowOf(claude)
            .isVisible()
            .catch(() => false))
      );
      await button('Expand all groups').click();
      await rowOf(claude).waitFor();
    },
    'Agenten: laufende Server und offene Pull Requests in der Leiste': async () => {
      await page.getByTitle(/^List servers listening/).click();
      await wait(500);
      await page.keyboard.press('Escape');
      await page.getByTitle(/^List open pull requests/).click();
      await shows('Per Klick geprüft');
      await page.keyboard.press('Escape');
    },
    'Board: Bahnen wechseln': async () => {
      await mode('Board');
      for (const name of ['Repository', 'None', 'Parent issue']) {
        const lane = button(name)
          .or(page.getByRole('radio', { name, exact: true }))
          .first();
        await lane.click();
        await wait(300);
        await shows('README ergänzen');
      }
    },
    'Workflows: Umschalten zwischen Gleis und Leitstand': async () => {
      await mode('Workflows');
      for (const name of ['Control', 'Track'])
        await page.getByText(name, { exact: true }).filter({ visible: true }).first().click();
      await shows('Implementation /goal');
    },
    // ---- aufräumen
    'Agenten: beenden und löschen': async () => {
      await mode('Agents');
      for (const a of [claude, omp]) {
        await menu(a, /^Delete/);
        await wait(500);
        const yes = page
          .getByRole('dialog')
          .or(page.getByRole('alertdialog'))
          .getByRole('button', { name: /^(Delete|Stop)/ });
        if (await yes.count()) await yes.last().click();
        await until(
          `${a.id} gelöscht`,
          async () => !(await agents()).some((x) => x.id === a.id),
          40_000
        );
      }
    },
  };

  // A picture is a proof, not the check: a slow one must not end the run
  const picture = (file) =>
    page
      .screenshot({ path: path.join(OUT, file), scale: 'css', timeout: 30_000 })
      .catch((error) => console.error(`ohne Bild ${file}: ${error.message.split('\n')[0]}`));
  const lines = [];
  let failed = 0;
  let n = 0;
  for (const [name, check] of Object.entries(checks)) {
    n++;
    if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) continue;
    errors.length = 0;
    let line;
    const shot = `${String(n).padStart(2, '0')}.png`;
    try {
      const said = await check();
      expect(!errors.length, `Seitenfehler ${errors.join(' | ')}`);
      line = `PASS  ${String(n).padStart(2, '0')} ${name}${said ? ` (${said})` : ''}`;
      await picture(shot);
    } catch (error) {
      failed++;
      line = `FAIL  ${String(n).padStart(2, '0')} ${name}: ${error.message.split('\n').slice(0, 3).join(' ')}`;
      await picture(`fehler-${shot}`);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
    }
    lines.push(line);
    console.log(line);
    fs.writeFileSync(path.join(OUT, 'klick.txt'), `${lines.join('\n')}\n`);
  }
  lines.push(`SUMME ${lines.length} geprüft, ${failed} fehlgeschlagen`);
  console.log(lines.at(-1));
  fs.writeFileSync(path.join(OUT, 'klick.txt'), `${lines.join('\n')}\n`);
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch((error) => {
  console.error(`ABBRUCH ${error.stack}`);
  process.exit(2);
});
