/* global document, localStorage -- read inside page.evaluate, in the browser */
// Inbox comfort evidence (AC-2..AC-7) through the real UI and the real send route.
// Needs a dev API + Vite with their own data dir (empty mailbox), and a git-init'd project dir:
//   DEVORBIT_DATA_PATH=/tmp/inbox-dev-data SERVER_PORT=3199 VITE_PORT=3198 node server/index.js
//   node scripts/review/inbox-komfort-e2e.mjs <playwright index.mjs> <project dir name>
// Writes docs/screenshots/inbox-*.png, docs/review/inbox-komfort-e2e.txt and -console.txt.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const [pwPath, projectDir = 'inbox-dev-proj'] = process.argv.slice(2);
const { chromium } = await import(pwPath);
const UI = 'http://localhost:3198/';
const API = 'http://localhost:3199/api';
const shots = 'docs/screenshots';
const log = [];
const consoleLines = [];
const check = (name, ok, detail = '') =>
  log.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` – ${detail}` : ''}`);

const browser = await chromium.launch();
const p = await browser.newPage({ viewport: { width: 1500, height: 950 } });
p.on('console', (m) => consoleLines.push(`[${m.type()}] ${m.text()}`));
p.on(
  'response',
  (r) =>
    r.status() >= 400 &&
    consoleLines.push(`[http ${r.status()}] ${r.request().method()} ${new URL(r.url()).pathname}`)
);
p.on('pageerror', (e) => consoleLines.push(`[pageerror] ${e.message}`));
// The file route would open the host's editor; record the call instead
const opened = [];
await p.route('**/api/files/open*', (r) => {
  opened.push({ url: new URL(r.request().url()).pathname, ...r.request().postDataJSON() });
  return r.fulfill({ json: { success: true } });
});
// Senders are the host's real sessions; the evidence shows fixture names only (contract: no real data)
const alias = new Map();
const mask = (v) => {
  if (Array.isArray(v)) return v.map(mask);
  if (!v || typeof v !== 'object') return v;
  const out = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mask(x)]));
  if (typeof out.from?.name === 'string') {
    if (!alias.has(out.from.name)) alias.set(out.from.name, `Worker ${'ABCDEFGH'[alias.size]}`);
    out.from = { ...out.from, name: alias.get(out.from.name) };
  }
  return out;
};
await p.route('**/api/agents/mailbox**', async (r) => {
  if (r.request().method() !== 'GET') return r.fallback();
  const res = await r.fetch();
  return r.fulfill({ response: res, json: mask(await res.json()) });
});
const pane = () => p.locator('[aria-label="Inbox"]').first();
const shot = (name) => pane().screenshot({ path: `${shots}/inbox-${name}.png` });
const rows = () => pane().locator('li[data-mail-id]');
const count = async () =>
  (
    await pane()
      .getByText(/^\d+ of \d+$/)
      .textContent()
  )?.trim();

try {
  await p.goto(UI, { waitUntil: 'load' });
  await p
    .getByText(/^Agents$/)
    .first()
    .waitFor({ timeout: 90000 });
  await p
    .getByRole('button', { name: /New task/ })
    .first()
    .click();
  await p
    .locator('div[role=dialog], [aria-modal]')
    .getByRole('button')
    .filter({ hasText: /\// })
    .first()
    .click();
  await p.getByText(projectDir, { exact: true }).click();
  await p.getByRole('button', { name: /Start agent/ }).click();
  await p.waitForTimeout(15000);
  const ws = JSON.parse(await p.evaluate(() => localStorage.getItem('devOrbitAgentWorkspace.v2')));
  const paneId = ws.tabs[0].panes[0];
  const list = await (await fetch(`${API}/agents`)).json();
  const all = Array.isArray(list) ? list : (list.sessions ?? list.agents ?? []);
  const senders = all
    .filter((x) => x.state === 'done' && x.kind === 'background')
    .slice(0, 4)
    .map((x) => x.id);
  execFileSync('node', ['scripts/review/inbox-fixtures.mjs', API, paneId, ...senders]);

  const button = p.getByRole('button', { name: /^Inbox \d+ unread/ });
  await button.waitFor({ timeout: 30000 });
  check(
    'AC-5 button counts unread/total',
    /Inbox 14 unread of 14/.test(await button.getAttribute('aria-label'))
  );
  await button.click();
  await pane().waitFor();

  // AC-2 grouping
  for (const [value, name] of [
    ['topic', '2-gruppe-thema'],
    ['agent', '2-gruppe-agent'],
    ['type', '2-gruppe-typ'],
  ]) {
    await pane()
      .locator('label', { hasText: /^Group/ })
      .locator('select')
      .selectOption(value);
    await p.waitForTimeout(300);
    const groups = await pane()
      .locator('section[aria-label]')
      .evaluateAll((s) => s.map((x) => x.getAttribute('aria-label')));
    check(`AC-2 group by ${value}`, groups.length > 1, groups.join(' | '));
    await shot(name);
  }
  await pane()
    .locator('label', { hasText: /^Group/ })
    .locator('select')
    .selectOption('topic');

  // AC-3 search, filters, sort
  await pane().getByLabel('Search all messages').fill('Overhead');
  await p.waitForTimeout(800);
  check('AC-3 full-text search "Overhead"', (await count()) === '2 of 14', await count());
  await shot('3-suche');
  await pane().getByLabel('Search all messages').fill('');
  await p.waitForTimeout(600);
  await pane().locator('label', { hasText: /^Type/ }).locator('select').selectOption('Status');
  check(
    'AC-3 filter type=Status',
    /^\d+ of 14$/.test(await count()) && (await count()) !== '14 of 14',
    await count()
  );
  await pane().locator('label', { hasText: /^Time/ }).locator('select').selectOption({ index: 1 });
  await pane().locator('label', { hasText: /^Sort/ }).locator('select').selectOption('oldest');
  await shot('3-filter');
  await pane().getByRole('button', { name: 'Clear filters' }).first().click();
  await pane().locator('label', { hasText: /^Sort/ }).locator('select').selectOption('newest');
  check('AC-3 clear filters', (await count()) === '14 of 14', await count());

  // AC-4 markdown, links, paths
  await rows().filter({ hasText: 'THRD AC-4-PR' }).first().locator('button').first().click();
  const body = pane().locator('.markdown, [class*=markdown], article').first();
  await p.waitForTimeout(800);
  const pathLink = pane().getByRole('link', { name: 'components/PaneMailbox.tsx' }).first();
  check('AC-4 relative path rendered as link', await pathLink.isVisible().catch(() => false));
  await pathLink.click().catch(() => {});
  await p.waitForTimeout(500);
  check(
    'AC-4 path opens via the app file route (/api/files/open*)',
    opened.length > 0,
    // the cwd is a real session folder of the host: only say whether one came along
    JSON.stringify(opened[0] && { ...opened[0], cwd: opened[0].cwd ? '<session cwd>' : null })
  );
  await shot('4-markdown-pfade');
  await rows().filter({ hasText: 'GD: Screenshots' }).first().locator('button').first().click();
  await p.waitForTimeout(800);
  check('AC-4 markdown table rendered', (await pane().locator('table').count()) > 0);
  await pane().locator('table').first().scrollIntoViewIfNeeded();
  await shot('4-markdown-tabelle');
  await rows().filter({ hasText: 'rc.103' }).first().locator('button').first().click();
  await p.waitForTimeout(800);
  const ext = pane().locator('a[href^="https://github.com/example"]').first();
  check(
    'AC-4 external link opens a new window',
    (await ext.getAttribute('target')) === '_blank',
    `target=${await ext.getAttribute('target')}`
  );
  void body;

  // AC-5 read/unread, archive, bulk, persisted
  await pane().locator('label', { hasText: /^Show/ }).locator('select').selectOption('unread');
  const unreadShown = await count();
  check('AC-5 opened messages are read', unreadShown === '11 of 14', unreadShown);
  await pane().locator('label', { hasText: /^Show/ }).locator('select').selectOption('all');
  await pane().getByLabel('Select all shown').check();
  await shot('5-bulk');
  await pane().getByRole('button', { name: 'Mark read' }).first().click();
  await p.waitForTimeout(800);
  const stored = await (await fetch(`${API}/agents/mailbox`)).json();
  const msgs = stored.messages ?? stored;
  check(
    'AC-5 bulk mark read persisted on the server',
    msgs.every((m) => m.readAt),
    `${msgs.filter((m) => m.readAt).length}/${msgs.length} read`
  );

  // AC-6 shortcuts
  await rows().first().locator('button').first().focus();
  await p.keyboard.press('Escape');
  await p.keyboard.press('j');
  await p.keyboard.press('j');
  await p.keyboard.press('k');
  await p.keyboard.press('Enter');
  await p.waitForTimeout(600);
  check(
    'AC-6 j/k + Enter open the second message',
    (await pane()
      .getByText(/^Mark (un)?read$/)
      .count()) > 0
  );
  await p.keyboard.press('u');
  await p.waitForTimeout(300);
  await p.keyboard.press('e');
  await p.waitForTimeout(800);
  const afterE = await (await fetch(`${API}/agents/mailbox`)).json();
  const archived = (afterE.messages ?? afterE).filter((m) => m.archivedAt);
  check(
    'AC-6 e archives (kept on the server, hidden)',
    archived.length === 1 && (afterE.messages ?? afterE).length === 14,
    `${archived.length} archived of ${(afterE.messages ?? afterE).length}`
  );
  await p.keyboard.press('/');
  check(
    'AC-6 / focuses the search',
    await p.evaluate(
      () => document.activeElement?.getAttribute('aria-label') === 'Search all messages'
    )
  );
  await p.keyboard.press('Escape');
  await p.keyboard.press('?');
  await p.waitForTimeout(300);
  check(
    'AC-6 ? opens the help',
    await p.getByRole('dialog', { name: 'Keyboard shortcuts' }).isVisible()
  );
  await shot('6-hilfe');
  const focusAt = await p.evaluate(() => {
    const a = document.activeElement;
    return `${a?.outerHTML.slice(0, 160)} inInbox=${!!a?.closest('[aria-label="Inbox"]')}`;
  });
  await p.keyboard.press('Escape');
  await p.waitForTimeout(300);
  check(
    'AC-6 Esc closes the help',
    !(await p.getByRole('dialog', { name: 'Keyboard shortcuts' }).isVisible()),
    `focus was ${focusAt}`
  );

  // AC-7 empty, loading, error
  await pane().getByLabel('Search all messages').fill('zzzkeintreffer');
  await p.waitForTimeout(800);
  check(
    'AC-7 empty state with clear action',
    await pane().getByText('No message matches the search and filters.').isVisible()
  );
  await shot('7-leer');
  await pane().getByLabel('Search all messages').fill('');
  await p.waitForTimeout(600);
  await p.route('**/api/agents/mailbox/*', async (r) => {
    if (r.request().method() !== 'GET') return r.fallback();
    await new Promise((res) => setTimeout(res, 2500));
    return r.fallback();
  });
  await rows().filter({ hasText: 'NOVH: Messung' }).first().locator('button').first().click();
  await p.waitForTimeout(400);
  check('AC-7 loading state', await pane().getByText('Loading message…').isVisible());
  await shot('7-laden');
  await p.waitForTimeout(2600);
  await p.unroute('**/api/agents/mailbox/*');
  await p.route('**/api/agents/mailbox?*', (r) =>
    r.fulfill({ status: 500, json: { error: 'boom' } })
  );
  await p.route('**/api/agents/mailbox', (r) =>
    r.fulfill({ status: 500, json: { error: 'boom' } })
  );
  await p.waitForTimeout(6000);
  check(
    'AC-7 error state with retry',
    await pane()
      .getByText(/Could not refresh the inbox/)
      .isVisible()
  );
  await shot('7-fehler');
  await p.unroute('**/api/agents/mailbox?*');
  await p.unroute('**/api/agents/mailbox');
  await pane()
    .getByRole('button', { name: 'Retry' })
    .click({ timeout: 3000 })
    .catch((e) => log.push(`note retry click: ${e.message.split('\n').slice(0, 6).join(' / ')}`));
  await p.waitForTimeout(1000);
  check(
    'AC-7 retry clears the error',
    !(await pane()
      .getByText(/Could not refresh the inbox/)
      .isVisible())
  );
} catch (e) {
  check('run', false, e.message.slice(0, 400));
  await p.screenshot({ path: '/tmp/inbox-e2e-fail.png' });
} finally {
  await p.unrouteAll({ behavior: 'ignoreErrors' });
  await browser.close();
}
const errors = consoleLines.filter((l) => /^\[(error|pageerror)\]/.test(l));
writeFileSync('docs/review/inbox-komfort-console.txt', consoleLines.join('\n') + '\n');
log.push(`console: ${consoleLines.length} lines, ${errors.length} errors`);
writeFileSync('docs/review/inbox-komfort-e2e.txt', log.join('\n') + '\n');
console.log(log.join('\n'));
