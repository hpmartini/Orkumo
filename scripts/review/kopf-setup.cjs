// Puts the isolated instance into the state of Hape's report (2026-12-09): two orchestrator panes
// split side by side, both with unread info messages (Inbox button) and the Status module button.
// Everything through the real UI and routes; the split lives in the page's storage, so every run
// opens it again. The other fixture agents open as tabs first, so the title bar's agent tab strip
// is busy (agent tabs sit where the project context tabs were).
// Usage: NODE_PATH=<dir with playwright> node scripts/review/kopf-setup.cjs [ui base] [api base]
const { openOrchestrator } = require('./thread-panel-open.cjs');

const call = (API) => async (method, path, body) => {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Origin: new URL(API).origin },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(data)}`);
  return data;
};

const paneIds = (p) =>
  p.$$eval('[data-agent-pane]', (els) => [
    ...new Set(els.filter((e) => e.offsetParent).map((e) => e.getAttribute('data-agent-pane'))),
  ]);

const BUSY_TABS = [
  'Checkout refactor',
  'Changelog draft',
  'Dependency audit',
  'Docs migration',
  'Webhook test on CI',
  'Index tuning',
];

/** Opens the busy state in `p`: split = false leaves the orchestrator alone in its tab */
async function openBusy(p, UI, API, { split = true } = {}) {
  const api = call(API);
  await p.goto(`${UI}/agents`);
  for (const name of BUSY_TABS) {
    const row = p.getByText(name).first();
    await row.waitFor({ timeout: 20_000 });
    await row.dblclick();
    await p.waitForTimeout(300);
  }
  await openOrchestrator(p, UI);
  if (split && (await paneIds(p)).length < 2) {
    await p.getByText('Pricing page copy').first().dblclick();
    // the split buttons show on hover of the pane tab
    await p.getByRole('tab', { name: /^Pricing page copy/ }).hover();
    await p.getByRole('button', { name: 'Split Pricing page copy right' }).click();
    await p.locator('[data-agent-pane="553b5df9"]:visible').first().waitFor();
  }
  const panes = await paneIds(p);
  const view = await api('GET', '/settings/agent-view');
  if (!panes.every((id) => view.orchestrators?.includes(id)))
    await api('PUT', '/settings/agent-view', {
      revision: view.revision,
      orchestrators: [...new Set([...(view.orchestrators ?? []), ...panes])],
      mainAgent: { ...view.mainAgent, keepAlive: false },
    });
  const { messages = [] } = await api('GET', '/agents/mailbox');
  const texts = [
    'STATUS: Checkout refactor merged, suite green (fixture).',
    'STATUS: Pricing copy draft ready for review (fixture).',
    'STATUS: Docs migration paused, waiting on a decision (fixture).',
  ];
  for (const pane of panes) {
    if (messages.some((m) => m.to?.id === pane)) continue;
    for (const text of texts)
      await api('POST', `/agents/panes/${pane}/message`, { text, level: 'info' });
  }
  // the mailbox polls: wait for the Inbox button of every pane
  await p
    .locator('[data-agent-pane] button[aria-label^="Inbox"]:visible')
    .nth(panes.length - 1)
    .waitFor({ timeout: 30_000 });
  await p.waitForTimeout(800);
  return panes;
}

module.exports = { openBusy };

if (require.main === module) {
  const { chromium } = require('playwright');
  const UI = process.argv[2] || 'http://localhost:5681';
  const API = process.argv[3] || 'http://localhost:3681/api';
  (async () => {
    const b = await chromium.launch();
    const p = await b.newPage({ viewport: { width: 1600, height: 900 } });
    console.log(JSON.stringify({ panes: await openBusy(p, UI, API) }));
    await b.close();
  })().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
