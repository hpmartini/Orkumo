// Cmd+1…9 jumps to agent tab n (A2, Hape 09.12.): on the agents and from another mode; Ctrl+n stays the mode switch
const { chromium } = require('playwright');
const { openBusy } = require('./kopf-setup.cjs');
(async () => {
  const [
    out = 'docs/nachweise/ohne-kontexte/threads',
    UI = 'http://localhost:5691',
    API = 'http://localhost:3691/api',
  ] = process.argv.slice(2);
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1600, height: 900 } });
  const errs = [];
  p.on(
    'console',
    (m) =>
      m.type() !== 'log' &&
      !/tailwind|\[vite\]/.test(m.text()) &&
      errs.push(`[${m.type()}] ${m.text()}`)
  );
  p.on(
    'response',
    (r) => r.status() >= 400 && errs.push(`${r.status()} ${r.request().method()} ${r.url()}`)
  );
  await openBusy(p, UI, API, { split: false });
  const strip = p.locator('[role="tablist"][aria-label="Attached agents"]');
  await strip.waitFor();
  const sel = async () =>
    strip
      .locator('[role="tab"]')
      .evaluateAll((t) => t.findIndex((x) => x.getAttribute('aria-selected') === 'true') + 1);
  const lines = [];
  lines.push(`start: tab ${await sel()}`);
  await p.keyboard.press('Meta+2');
  await p.waitForTimeout(400);
  lines.push(`Meta+2: tab ${await sel()} url ${new URL(p.url()).pathname}`);
  await p.screenshot({
    path: `${out}/cmd-2-agent-tab.png`,
    clip: { x: 0, y: 0, width: 1600, height: 240 },
  });
  await p.keyboard.press('Control+2');
  await p.waitForTimeout(800);
  lines.push(`Control+2 (Modus): url ${new URL(p.url()).pathname}`);
  await p.keyboard.press('Meta+3');
  await p.waitForTimeout(800);
  lines.push(`Meta+3 von dort: tab ${await sel()} url ${new URL(p.url()).pathname}`);
  await p.screenshot({
    path: `${out}/cmd-3-aus-anderem-modus.png`,
    clip: { x: 0, y: 0, width: 1600, height: 240 },
  });
  lines.push(`console/HTTP ≥400: ${errs.length ? errs.join(' | ') : 'keine'}`);
  console.log(lines.join('\n'));
  await b.close();
})();
