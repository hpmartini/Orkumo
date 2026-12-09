// Opens the fixture orchestrator ("Release 4.2 orchestrator") in the UI view and saves a screenshot.
// Usage: NODE_PATH=<dir with playwright> node scripts/review/thread-panel-open.cjs <baseUrl> <png> [width]
const { chromium } = require('playwright');

async function openOrchestrator(page, base) {
  await page.goto(`${base}/agents`);
  const row = page.getByText('Release 4.2 orchestrator').first();
  await row.waitFor({ timeout: 20_000 });
  await row.dblclick();
  const pane = page.locator('[data-chat-pane]:visible').first();
  await pane.waitFor({ timeout: 10_000 }).catch(async () => {
    // opened as terminal: switch the pane to the UI view
    await page
      .getByRole('button', { name: /UI view/i })
      .first()
      .click();
    await pane.waitFor({ timeout: 10_000 });
  });
  // thread tab row (setting on) or the thread controls in the list head / pane header (default)
  await page
    .locator('[data-thread-tabs], [data-thread-controls]')
    .first()
    .waitFor({ timeout: 15_000 });
  await page.waitForTimeout(1500);
  return pane;
}

module.exports = { openOrchestrator };

if (require.main === module) {
  const [base, png, width] = process.argv.slice(2);
  (async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
    const page = await browser.newPage({ viewport: { width: Number(width || 1440), height: 900 } });
    const errors = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await openOrchestrator(page, base);
    await page.screenshot({ path: png });
    console.log(JSON.stringify({ png, consoleErrors: errors }));
    await browser.close();
  })().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
