/* global document */
// #354, #355, #356 in the running packaged app (funktionen-app.sh), with real clicks and keys.
// Usage: PW=<playwright package> node scripts/review/funktionen-chat.cjs <cdpPort> <fixtureDir> <outDir>
const { chromium } = require(process.env.PW || 'playwright');
const fs = require('fs');
const path = require('path');

const [CDP, FX, OUT] = process.argv.slice(2);
fs.mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const lines = [];
const check = (id, ok, detail) => {
  lines.push(`${ok ? 'PASS' : 'FAIL'} ${id}: ${JSON.stringify(detail)}`);
  console.log(lines.at(-1));
};

(async () => {
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`);
  let page;
  for (let i = 0; i < 120 && !page; i++) {
    for (const p of browser.contexts().flatMap((c) => c.pages()))
      if (
        await p
          .getByRole('group', { name: 'Mode' })
          .count()
          .catch(() => 0)
      )
        page = p;
    if (!page) await wait(1000);
  }
  if (!page) throw new Error('no app window');
  await page.setViewportSize({ width: 1440, height: 900 });
  const shot = (name) => page.screenshot({ path: path.join(OUT, `${name}.png`) });
  const dialog = page.getByRole('dialog', { name: 'New chat' });
  const openChat = async (harness = 'Claude Code') => {
    await page.getByRole('button', { name: /^More: new agent/ }).click();
    await page.getByRole('menuitem', { name: /chat/i }).first().click();
    await dialog.waitFor();
    await wait(400);
    const picker = dialog
      .getByRole('button', { name: /Oh My Pi/ })
      .or(dialog.getByRole('combobox'));
    if (harness === 'Claude Code' && (await picker.first().innerText()).includes('Oh My Pi')) {
      await picker.first().click();
      await page.getByRole('option', { name: 'Claude Code', exact: true }).click();
    }
  };
  const field = dialog.getByLabel('Task description');

  // ---- #355
  await openChat();
  await field.click();
  await page.keyboard.type('alter Text');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await openChat();
  await field.focus();
  await shot('355-wieder-offen');
  const selected = await field.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd));
  await page.keyboard.type('neu');
  check('#355 Tippen ersetzt den alten Text', (await field.inputValue()) === 'neu', {
    markiert: selected,
    danach: await field.inputValue(),
  });

  // ---- #354: the job is listed only seconds after its tab opened
  const sid = '8ad3a501-8a76-4085-b7b0-431272c71900';
  await field.fill(`/resume ${sid}`);
  await shot('354-eingabe');
  await page.keyboard.press('Escape'); // the suggestions, if open
  if (!(await dialog.count())) await openChat();
  await dialog.getByRole('button', { name: /Start chat/ }).click();
  const pane = page.locator(`[data-agent-pane="${sid.slice(0, 8)}"]`);
  const seen = [];
  for (let i = 0; i < 20; i++) {
    await wait(500);
    seen.push(await pane.count());
  }
  await shot('354-nach-10s');
  const attached = fs
    .readFileSync(path.join(FX, 'claude.log'), 'utf8')
    .match(/"attach", "8ad3a501"/g);
  check('#354 genau ein Attach', attached?.length === 1, { attach: attached?.length ?? 0 });
  check('#354 Tab bleibt offen', seen.slice(2).every(Boolean), { jeHalbeSekunde: seen.join('') });

  // ---- an agent that fails at its start (omp with an unknown session) is not started in a loop
  await openChat('Oh My Pi');
  await field.fill('/resume 01a1c9b5-7087-7460-91a2-36fa4563f9ca');
  await dialog.getByRole('button', { name: /Start chat/ }).click();
  await wait(15_000);
  const starts = fs
    .readFileSync(path.join(FX, 'app.log'), 'utf8')
    .split('\n')
    .filter((l) => l.includes('Spawning shell') && l.includes('/omp')).length;
  await shot('omp-start-gescheitert');
  const meldung = await page
    .getByText(/ended right after starting/)
    .filter({ visible: true })
    .count();
  check('omp-Start scheitert einmal und sagt es', starts === 1 && meldung > 0, { starts, meldung });

  // ---- #356: a sub-agent of a Claude session, its transcript written while the view is open
  const long = '5c7a1d2e-3f40-4b5c-9d6e-7f8091a2b3c4';
  const projects = path.join(FX, 'claude/projects');
  const folder = fs
    .readdirSync(projects)
    .map((d) => path.join(projects, d))
    .find((d) => fs.existsSync(path.join(d, `${long}.jsonl`)));
  const base = { sessionId: long, timestamp: new Date().toISOString(), cwd: path.join(FX, 'proj') };
  const id = `toolu_sub_${Date.now()}`;
  const say = (content, n, extra = {}) =>
    `${JSON.stringify({ ...base, ...extra, type: 'assistant', uuid: `${id}-${n}`, message: { id: `${id}-${n}`, role: 'assistant', model: 'claude-opus-5-5', content } })}\n`;
  fs.appendFileSync(
    path.join(folder, `${long}.jsonl`),
    `${JSON.stringify({ ...base, type: 'user', uuid: `${id}-u`, message: { role: 'user', content: 'Bitte nachsehen.' } })}\n` +
      say(
        [
          {
            type: 'tool_use',
            id,
            name: 'Agent',
            input: { description: 'Nachsehen', prompt: 'Sieh nach.', subagent_type: 'Explore' },
          },
        ],
        0
      )
  );
  const subs = path.join(folder, long, 'subagents');
  fs.mkdirSync(subs, { recursive: true });
  fs.writeFileSync(
    path.join(subs, `agent-${id}.meta.json`),
    JSON.stringify({ toolUseId: id, agentType: 'Explore' })
  );
  fs.writeFileSync(
    path.join(subs, `agent-${id}.jsonl`),
    say([{ type: 'text', text: 'Unteragent: erster Schritt' }], 1, { isSidechain: true })
  );
  await page.getByText('Long log', { exact: true }).first().dblclick();
  await wait(2500);
  const ui = page.getByRole('button', { name: 'UI view', exact: true }).filter({ visible: true });
  if (await ui.count()) await ui.first().click();
  await wait(4000);
  const chip = page
    .locator('[data-agent-pane="long-1"]')
    .getByRole('button', { name: /Nachsehen/ })
    .filter({ visible: true });
  await shot('356-chat');
  if (await chip.count()) await chip.first().click();
  await wait(1000);
  await shot('356-detail');
  const text = await page.evaluate(() => document.body.innerText);
  check('#356 Detail zeigt die Schritte', text.includes('Unteragent: erster Schritt'), {
    chips: await chip.count(),
    leerhinweis: /No sub-agent output yet/.test(text),
  });
  fs.writeFileSync(path.join(OUT, 'chat.txt'), `${lines.join('\n')}\n`);
  await browser.close(); // only disconnects
  process.exit(lines.some((line) => line.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
