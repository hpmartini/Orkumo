// "Before" of the side panel work: plan, shell and sub-agent chips in the chat of the orchestrator
// and of a worker, at 1600 and 1280. Fixture: scripts/review/sidepanel-fixture.cjs.
// Usage: NODE_PATH=<dir with playwright> node scripts/review/sidepanel-vorher.cjs <out> [ui] [api]
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { openBusy } = require('./kopf-setup.cjs');

const [out = 'docs/nachweise/sidepanel-plan-shells/vorher', UI = 'http://localhost:5692', API = 'http://localhost:3692/api'] =
  process.argv.slice(2);

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1600, height: 900 } });
  await openBusy(p, UI, API, { split: false });
  await p.waitForTimeout(1500);
  for (const w of [1600, 1280]) {
    await p.setViewportSize({ width: w, height: 900 });
    await p.waitForTimeout(800);
    await p.screenshot({ path: path.join(out, `${w}-orchestrator.png`) });
  }
  // the running turn's work belongs to the thread of the last prompt
  await p.setViewportSize({ width: 1600, height: 900 });
  await p.locator('[data-thread-side]').getByText('Billing · Webhook retries').first().click();
  await p.waitForTimeout(1500);
  await p.screenshot({ path: path.join(out, '1600-orchestrator-thread.png') });
  await p.locator('[data-title-tabs] button[aria-label^="All tabs"]').click();
  await p.getByRole('menu', { name: 'All tabs' }).getByRole('menuitem', { name: /Changelog draft/ }).click();
  await p.waitForTimeout(2000);
  await p.screenshot({ path: path.join(out, '1600-worker.png') });
  await b.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
