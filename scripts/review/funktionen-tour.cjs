/* global document, location */
// First pass through the running packaged app (funktionen-app.sh): opens every mode with a real click, at
// 1440 px and in a narrow window, and records what is on screen, page errors and failed requests.
// Usage: PW=<playwright package> node scripts/review/funktionen-tour.cjs <cdpPort> <outDir>
const { chromium } = require(process.env.PW || 'playwright');
const fs = require('fs');
const path = require('path');

const [CDP, OUT] = process.argv.slice(2);
fs.mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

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
  let problems = [];
  page.on('pageerror', (e) => problems.push(`pageerror ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && problems.push(`console ${m.text()}`));
  page.on('response', (r) => r.status() >= 400 && problems.push(`${r.status()} ${r.url()}`));

  const report = [];
  const record = async (name) => {
    await wait(3500);
    await page.screenshot({ path: path.join(OUT, `${name}.png`) });
    const seen = await page.evaluate(() => {
      const visible = (el) =>
        el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
      const buttons = [
        ...document.querySelectorAll('button,[role=tab],[role=menuitem],select,input,textarea'),
      ]
        .filter(visible)
        .map((b) => ({
          name: (
            b.getAttribute('aria-label') ||
            b.innerText ||
            b.title ||
            b.placeholder ||
            ''
          ).trim(),
          disabled: !!b.disabled,
        }));
      return {
        hash: location.hash,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        unnamed: buttons.filter((b) => !b.name).length,
        controls: [...new Set(buttons.map((b) => b.name + (b.disabled ? ' (aus)' : '')))],
        text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 1500),
      };
    });
    report.push({ name, ...seen, problems: [...new Set(problems)] });
    problems = [];
  };

  const modes = page.getByRole('group', { name: 'Mode' });
  for (const [size, width] of [
    ['1440', 1440],
    ['schmal', 900],
  ]) {
    await page.setViewportSize({ width, height: 900 });
    const names = await modes
      .getByRole('button')
      .evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
    for (const name of names) {
      const button = modes.getByRole('button', { name, exact: true });
      // a click on the active mode folds the side panel
      if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
      await record(`${size}-${name.replace(/\W+/g, '-').toLowerCase()}`);
    }
    for (const route of ['dashboard', 'usage']) {
      await page.evaluate((r) => void (location.hash = `#/${r}`), route);
      await record(`${size}-${route}`);
    }
  }
  fs.writeFileSync(path.join(OUT, 'tour.json'), JSON.stringify(report, null, 1));
  for (const r of report)
    console.log(
      `## ${r.name} ${r.hash} overflow=${r.overflowX} unnamed=${r.unnamed}\n  ${r.controls.join(' | ').slice(0, 900)}\n  TEXT ${r.text.slice(0, 500)}\n  PROBLEME ${JSON.stringify(r.problems).slice(0, 600)}`
    );
  await browser.close(); // only disconnects: the app keeps running
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
