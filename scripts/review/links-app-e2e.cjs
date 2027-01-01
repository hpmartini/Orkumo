/* global document, localStorage, location, NodeFilter -- read inside page.evaluate, in the renderer */
// Cmd-click and middle click on URLs, files, folders and `path:line` in the packaged app (contract
// orkumo-ansicht, AC-1/AC-2): UI view text, code block, tool output, terminal pane, Cockpit.
// Everything is real up to the last call: shell.openExternal is replaced in the main process, and
// `open`, `code` and `osascript` are recorders on the PATH (links-app.sh), so nothing opens on the desktop.
// Usage: links-app.sh (starts it): node links-app-e2e.cjs <app binary> <fixtureDir> <out> <port>
const { _electron } = require(process.env.PW || 'playwright');
const fs = require('fs');
const path = require('path');

const [BIN, FX, OUT, PORT] = process.argv.slice(2);
fs.mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const CALLS = path.join(FX, 'calls.log');
const PROJ = path.join(FX, 'proj');
const HOME = path.join(FX, 'home');
const real = (p) => fs.realpathSync(p);
const lines = [];
let failed = 0;
const shown = (v) => JSON.stringify(v).replaceAll(FX, '<fixture>');
const check = (id, ok, detail) => {
  if (!ok) failed++;
  const line = `${ok ? 'PASS' : 'FAIL'} ${id}: ${shown(detail)}`;
  lines.push(line);
  console.log(line);
};

(async () => {
  let app;
  let page;
  try {
    const env = {
      ...process.env,
      HOME,
      ZDOTDIR: HOME,
      CFFIXED_USER_HOME: HOME,
      NVM_DIR: path.join(FX, 'nvm'), // the app puts <NVM_DIR>/versions/node/*/bin first on the PATH
      VSCODE_PATH: path.join(FX, 'Visual Studio Code.app'),
      CLAUDE_CONFIG_DIR: path.join(FX, 'claude'),
      CLAUDE_CLI_PATH: path.join(FX, 'bin/claude'),
      MW_BIN: path.join(FX, 'bin/mw'),
      DEVHUB_PREMIUM_DIR: process.env.MODULES || path.join(FX, 'modules'),
      SERVER_PORT: PORT,
      ORKUMO_USER_DATA_DIR: path.join(FX, 'userdata'),
      ORKUMO_DISABLE_UPDATES: '1',
      ORKUMO_GITHUB_POLL: '0',
    };
    for (const k of ['ELECTRON_RUN_AS_NODE', 'ORKUMO_PANE_ID', 'DEVORBIT_DATA_PATH', 'NODE_ENV'])
      delete env[k];
    app = await _electron.launch({ executablePath: BIN, args: [], env, timeout: 90_000 });
    check('gepackte App', await app.evaluate(({ app: a }) => a.isPackaged), {
      version: await app.evaluate(({ app: a }) => a.getVersion()),
    });
    await app.evaluate(({ shell }) => {
      globalThis.__external = [];
      shell.openExternal = async (url) => void globalThis.__external.push(url);
      shell.openPath = async (p) => (globalThis.__external.push(`openPath ${p}`), '');
    });
    for (let i = 0; i < 180 && !page; i++) {
      for (const w of app.windows())
        if (
          await w
            .getByRole('group', { name: 'Mode' })
            .count()
            .catch(() => 0)
        )
          page = w;
      if (!page) await wait(500);
    }
    if (!page) throw new Error('no app window');
    const modes = page.getByRole('group', { name: 'Mode' });
    const shot = (name) => page.screenshot({ path: path.join(OUT, `app-${name}.png`) });

    const reset = async () => {
      fs.writeFileSync(CALLS, '');
      await app.evaluate(() => void (globalThis.__external.length = 0));
    };
    /** What reached the system: recorded commands (without the read-only question for the default app) */
    const calls = async () => {
      await wait(900);
      const run = fs
        .readFileSync(CALLS, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
        .filter(([cmd]) => cmd !== 'osascript');
      const urls = await app.evaluate(() => globalThis.__external.slice());
      return [...run, ...urls.map((u) => ['shell.openExternal', u])];
    };
    const GESTURES = [
      ['Cmd-Klick', { modifier: 'Meta' }],
      ['Mittelklick', { button: 'middle' }],
    ];
    const press = async ({ x, y }, { button = 'left', modifier } = {}) => {
      await page.mouse.move(x - 3, y);
      if (modifier) await page.keyboard.down(modifier);
      await page.mouse.move(x, y);
      await wait(400);
      await page.mouse.click(x, y, { button });
      if (modifier) await page.keyboard.up(modifier);
    };
    /** Screen position of the last visible occurrence of `text` below `root` */
    const spot = async (root, text) => {
      for (let i = 0; i < 20; i++) {
        const at = await page.evaluate(
          ([root, text]) => {
            let hit = null;
            for (const el of document.querySelectorAll(root)) {
              const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
              for (let n = walk.nextNode(); n; n = walk.nextNode()) {
                const i = n.data.indexOf(text);
                if (i < 0 || !n.parentElement.checkVisibility()) continue;
                const range = document.createRange();
                range.setStart(n, i + Math.floor(text.length / 2));
                range.setEnd(n, i + Math.floor(text.length / 2) + 1);
                n.parentElement.scrollIntoView({ block: 'center' });
                const r = range.getBoundingClientRect();
                if (r.width) hit = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
              }
            }
            return hit;
          },
          [root, text]
        );
        if (at) return at;
        await wait(500);
      }
      throw new Error(`"${text}" is not in ${root}`);
    };
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

    const office = path.join(HOME, 'Mein Büro');
    const pdf = real(path.join(office, 'Übersicht März.pdf'));
    const ts = real(path.join(PROJ, 'src/app.ts'));
    const run = real(path.join(PROJ, 'deploy.sh'));
    const open = (...args) => [['open', ...args]];
    const code = (file, line, folder = real(PROJ)) => [
      ['code', ...(folder ? [folder] : []), '-g', `${file}:${line}`],
    ];
    const web = (url) => [['shell.openExternal', url]];
    const inText = async (place, root, cases) => {
      for (const [what, text, expected] of cases)
        for (const [name, gesture] of GESTURES) {
          await reset();
          await spot(root, text);
          await wait(200);
          await press(await spot(root, text), gesture);
          const got = await calls();
          check(`${place} · ${what} · ${name}`, same(got, expected), got);
        }
    };

    // ---- the UI view of an agent
    await page.getByText('Long log', { exact: true }).first().waitFor({ timeout: 60_000 });
    await page.getByText('Long log', { exact: true }).first().dblclick();
    await wait(2000);
    const ui = page.getByRole('button', { name: 'UI view', exact: true }).filter({ visible: true });
    if (await ui.count()) await ui.first().click();
    const LOG = '[data-agent-pane="long-1"][data-chat-pane] [role=log]';
    await page.locator(LOG).first().waitFor({ timeout: 60_000 });
    await wait(4000);
    await inText('Chat', LOG, [
      ['URL', 'https://example.org/chat?a=1', web('https://example.org/chat?a=1')],
      ['Datei mit Leerzeichen und Umlaut', 'Büro/Übersicht März.pdf', open(pdf)],
      ['Ordner', '~/Mein Büro/Ablage', open(real(path.join(office, 'Ablage')))],
      ['Pfad mit Zeile, relativ', 'src/app.ts:12', code(ts, 12)],
      [
        'TypeScript ohne Zeile',
        'src/start.ts',
        [['code', real(PROJ), real(path.join(PROJ, 'src/start.ts'))]],
      ],
      ['Ordner, relativ', 'in docs/bilder', open(real(path.join(PROJ, 'docs/bilder')))],
      ['mailto', 'team@example.org', web('mailto:team@example.org')],
      ['Skript wird nur gezeigt', './deploy.sh', open('-R', run)],
    ]);
    await shot('chat');
    await inText('Codeblock', `${LOG} pre`, [
      ['URL', 'https://example.org/code', web('https://example.org/code')],
      ['Datei', `${PROJ}/docs/plan.md`, open(real(path.join(PROJ, 'docs/plan.md')))],
      ['Ordner', `${PROJ}/docs/bilder`, open(real(path.join(PROJ, 'docs/bilder')))],
      ['Pfad mit Zeile und Spalte', 'src/app.ts:30:5', code(ts, '30:5')],
    ]);
    // tool calls show with the steps switched on, their output in a folded block
    const paneOf = '[data-agent-pane="long-1"][data-chat-pane]';
    await page
      .locator(paneOf)
      .getByRole('button', { name: 'Show thinking and tool calls', exact: true })
      .click();
    await wait(1500);
    await page.locator(`${LOG} summary`, { hasText: 'liste-belege' }).last().click();
    await wait(800);
    await inText('Werkzeugausgabe', LOG, [
      ['URL', 'https://example.org/tool', web('https://example.org/tool')],
      ['Datei', 'belege/ac-1.png', open(real(path.join(PROJ, 'belege/ac-1.png')))],
      ['Ordner', `${PROJ}/belege/alt`, open(real(path.join(PROJ, 'belege/alt')))],
      ['Pfad mit Zeile', 'src/app.ts:77', code(ts, 77)],
    ]);
    await shot('werkzeug');

    // ---- AC-2: nothing runs, and the reader learns why
    const says = async (id, text, words) => {
      await reset();
      await press(await spot(LOG, text), GESTURES[0][1]);
      const got = await calls();
      const body = await page.locator('body').innerText();
      const hit = body.split('\n').find((l) => words.test(l));
      check(id, got.length === 0 && !!hit, { got, meldung: hit });
      await shot(id.replace(/\W+/g, '-'));
      await wait(4000);
    };
    await says('Fehlende Datei meldet sich', '/gibt/es/nicht.md', /not found|nicht gefunden/i);
    await says('Gesperrtes Schema meldet sich', 'Einstellungen', /^Not opened/);

    await says('Gesperrtes Schema im Text meldet sich', 'smb://server/share', /^Not opened.*smb:/);

    // ---- a terminal pane
    await page.evaluate((id) => {
      localStorage.setItem(
        'devOrbitAgentWorkspace.v2',
        JSON.stringify({ openIds: [id], activeId: id })
      );
      location.reload();
    }, `shell:e2e1:${PROJ}`);
    const screen = page.locator('[data-agent-pane^="shell:"] .xterm-screen');
    await screen.waitFor({ timeout: 60_000 });
    await wait(3000);
    for (const [what, text, expected] of [
      ['URL', 'https://example.org/term', web('https://example.org/term')],
      ['Datei', `${PROJ}/docs/plan.md`, open(real(path.join(PROJ, 'docs/plan.md')))],
      ['Ordner', `${PROJ}/docs/bilder`, open(real(path.join(PROJ, 'docs/bilder')))],
      ['Pfad mit Zeile, relativ', 'src/app.ts:12', code(ts, 12)],
      ['Skript wird nur gezeigt', `${PROJ}/deploy.sh`, open('-R', run)],
    ])
      for (const [name, gesture] of GESTURES) {
        await screen.click({ position: { x: 300, y: 200 } });
        await page.keyboard.type(`clear; printf '${text}\\n'`);
        await page.keyboard.press('Enter');
        await wait(900);
        await reset();
        const { x, y } = await screen.boundingBox();
        await press({ x: x + 50, y: y + 8 }, gesture);
        const got = await calls();
        check(`Terminal · ${what} · ${name}`, same(got, expected), got);
      }
    await shot('terminal');

    // ---- the Cockpit module
    await modes.getByRole('button', { name: 'Cockpit', exact: true }).click();
    await page.getByText('Beleg ansehen').first().waitFor({ timeout: 30_000 });
    await wait(1500);
    await shot('cockpit');
    const note = path.join(HOME, 'notizen/plan.md');
    await inText('Cockpit', 'body', [
      ['URL', 'example.org/cockpit', web('https://example.org/cockpit')],
      ['Datei', 'notizen/beleg.png', open(real(path.join(HOME, 'notizen/beleg.png')))],
      ['Ordner', 'notizen/ablage', open(real(path.join(HOME, 'notizen/ablage')))],
      ['Pfad mit Zeile', 'notizen/plan.md:4', open(real(note))],
      ['Datei außerhalb des Benutzerordners', '/etc/hosts', open('-R', real('/etc/hosts'))],
    ]);
  } catch (err) {
    check('Lauf', false, String(err).slice(0, 500));
    await page?.screenshot({ path: path.join(OUT, 'app-fehler.png') }).catch(() => {});
  } finally {
    await Promise.race([app?.close().catch(() => {}), wait(15_000)]);
  }
  fs.writeFileSync(path.join(OUT, 'links-app.txt'), lines.join('\n') + '\n');
  console.log(`${lines.length - failed} PASS, ${failed} FAIL`);
  process.exit(failed ? 1 : 0);
})();
