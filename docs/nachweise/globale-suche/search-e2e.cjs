/* global performance, document -- node 22 global and the page context inside page.evaluate */
// I-08 e2e: Cmd+K searches every source, grouped with context, filters, keyboard, preview, recents, fuzzy,
// commands, loading/error states; no source code or filesystem hits; latency p50/p95.
// Frames only show harmless data (own session, own attachment, agent definitions, commands);
// private sources (transcripts, history, cockpit, memories) are proven by API counts, never by titles.
// Usage: node search-e2e.cjs <preview url> <out dir> [api base]
const { chromium } = require('playwright');
const url = process.argv[2];
const out = process.argv[3];
const api = process.argv[4] || 'http://127.0.0.1:3801';
const WORD = 'quillfeather';

const search = async (q, sources) => {
  const t0 = performance.now();
  const r = await fetch(
    `${api}/api/search?q=${encodeURIComponent(q)}${sources ? `&sources=${sources}` : ''}`
  );
  const j = await r.json();
  return { ...j, wallMs: performance.now() - t0 };
};
const pct = (xs, p) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))];

(async () => {
  const results = {};
  // own harmless attachment for the agent-files source
  const up = await fetch(`${api}/api/agents/files?name=${WORD}-checklist.md`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: `# ${WORD} checklist\n\nVerify the search dialog: grouping, filters, preview, recents.\n`,
  });
  results.upload = up.status;

  const browser = await chromium.launch();
  const ctx = await browser.newContext({
    viewport: { width: 1800, height: 1000 },
    recordVideo: { dir: out + '/video', size: { width: 1800, height: 1000 } },
  });
  const page = await ctx.newPage();
  const errors = [];
  const failed = [];
  let phase = 'normal';
  page.on('console', (m) => m.type() === 'error' && errors.push(`[${phase}] ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`[${phase}] pageerror ${e.message}`));
  page.on('response', (r) => r.status() >= 400 && failed.push(`[${phase}] ${r.status()} ${r.url()}`));
  const shot = (name) => page.screenshot({ path: `${out}/${name}.png` });
  const dialog = page.getByRole('dialog', { name: 'Search everywhere' });
  const input = page.getByRole('combobox', { name: 'Search everywhere' });
  const openSearch = async () => {
    await page.keyboard.press('Meta+K');
    await dialog.waitFor({ timeout: 5000 });
  };
  const typeQuery = async (q) => {
    await input.fill('');
    await input.type(q, { delay: 40 });
    await page.waitForTimeout(700);
  };
  const groups = () => page.getByRole('listbox', { name: 'Results' }).getByRole('group').evaluateAll(
    (gs) => gs.map((g) => `${g.getAttribute('aria-label')}:${g.querySelectorAll('[role=option]').length}`)
  );

  await page.goto(url + '/#/agents', { waitUntil: 'networkidle' });
  await page.waitForTimeout(2000);

  // The session row comes from the preview's `claude agents --json` stand-in (a harmless fixture row
  // named "quillfeather search walkthrough"); the stand-in starts no Claude Code, so no real session exists.

  // 1. Cmd+K opens; empty state (no recents yet)
  await openSearch();
  await page.waitForTimeout(400);
  await shot('01-open-empty');

  // 2. loading state: the API answers late
  phase = 'loading';
  await page.route('**/api/search**', async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await input.type(WORD, { delay: 30 });
  await page.waitForTimeout(500);
  results.loadingVisible = await page.getByText('Searching…').first().isVisible();
  await shot('02-loading');
  await page.waitForTimeout(2000);
  await page.unroute('**/api/search**');
  phase = 'normal';

  // 3. grouped results with context: own session + own attachment
  await typeQuery(WORD);
  results.groupsWord = await groups();
  await shot('03-grouped-results');

  // 4. keyboard: ArrowDown moves the active row, preview follows
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(300);
  results.previewText = (await page.getByRole('region', { name: 'Preview' }).innerText()).slice(0, 120);
  await shot('04-keyboard-preview');

  // 5. filter chip: Agents only, then query "reviewer" (unfiltered it would show private titles)
  await page.getByRole('toolbar', { name: 'Filter by source' }).getByRole('button', { name: 'Agents' }).click();
  await page.waitForTimeout(300);
  await typeQuery('reviewer');
  results.groupsReviewerAgents = await groups();
  results.agentsChipPressed = await page
    .getByRole('toolbar', { name: 'Filter by source' })
    .getByRole('button', { name: 'Agents' })
    .getAttribute('aria-pressed');
  await shot('05-filter-agents');

  // 6. fuzzy: typo still finds the agent
  await typeQuery('revewer');
  results.groupsFuzzy = await groups();
  await shot('06-fuzzy-typo');
  await page.getByRole('toolbar', { name: 'Filter by source' }).getByRole('button', { name: 'All' }).click();
  await page.waitForTimeout(300);

  // 7. commands are a source in the same palette
  await typeQuery('open btw');
  results.groupsCommands = await groups();
  await shot('07-commands');

  // 8. no matches
  await typeQuery('zzqxjv');
  results.emptyText = await page.getByText('No matches for').first().innerText().catch(() => '');
  await shot('08-no-matches');

  // 9. Enter on a result records a recent search; reopening shows recents
  await typeQuery(WORD);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(800);
  if (await dialog.isVisible()) await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await openSearch();
  await page.waitForTimeout(400);
  results.recents = await page.getByRole('listbox', { name: 'Recent searches' }).getByRole('option').allInnerTexts().catch(() => []);
  await shot('09-recents');

  // 10. error state with Retry
  phase = 'error';
  await page.route('**/api/search**', (route) => route.fulfill({ status: 500, body: 'boom' }));
  await typeQuery(WORD);
  results.errorAlert = await page.getByRole('alert').first().innerText().catch(() => '');
  await shot('10-error');
  await page.unroute('**/api/search**');
  await page.getByRole('button', { name: 'Retry' }).click();
  await page.waitForTimeout(800);
  phase = 'normal';
  results.afterRetry = await groups();
  await shot('11-after-retry');
  results.focusAfterRetry = await page.evaluate(() => document.activeElement?.getAttribute('role'));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  results.closedByEscape = !(await dialog.isVisible());

  // API proofs: every source answers, no code/filesystem source, no code hits, latency
  const all = await search(WORD);
  results.sources = all.sources;
  results.wordBySource = all.hits.reduce((m, h) => ((m[h.source] = (m[h.source] || 0) + 1), m), {});
  const perSource = {};
  for (const [src, q] of [
    ['sessions', WORD],
    ['agents', 'reviewer'],
    ['transcripts', 'worktree'],
    ['cockpit', 'review'],
    ['history', 'worktree'],
    ['memories', 'worktree'],
    ['agentFiles', WORD],
  ])
    perSource[src] = (await search(q, src)).hits.length;
  results.hitsPerSource = perSource;
  const negative = {};
  for (const q of ['package.json', 'createSearchIndex', 'globalSearch.js', 'node_modules', '/etc/hosts', 'id_rsa', '.env'])
    negative[q] = (await search(q)).hits
      .filter((h) => /(\.(js|ts|tsx|json|env)$|node_modules|\/etc\/|id_rsa)/.test(h.title) && h.source !== 'transcripts' && h.source !== 'history')
      .map((h) => h.source);
  results.negativeCodeOrFsHits = negative;
  results.unknownSources = all.sources.map((s) => s.id).filter(
    (id) => !['sessions', 'agents', 'transcripts', 'cockpit', 'history', 'memories', 'agentFiles'].includes(id)
  );
  const took = [];
  const wall = [];
  const qs = [WORD, 'reviewer', 'revewer', 'worktree', 'impeccable', 'split', 'merge', 'search dialog', 'ab', 'zzqxjv'];
  for (let i = 0; i < 10; i++)
    for (const q of qs) {
      const r = await search(q);
      took.push(r.tookMs);
      wall.push(r.wallMs);
    }
  results.latency = {
    n: took.length,
    tookP50: pct(took, 0.5),
    tookP95: pct(took, 0.95),
    wallP50: +pct(wall, 0.5).toFixed(1),
    wallP95: +pct(wall, 0.95).toFixed(1),
  };

  console.log('results', JSON.stringify(results, null, 1));
  console.log('errors', errors);
  console.log('failed', failed);
  await ctx.close();
  await browser.close();
})();
