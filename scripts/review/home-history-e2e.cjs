/* global getComputedStyle */
// e2e home-history: the composer's ArrowUp takes the previous message only with the caret at
// line 1, column 1 (not anywhere on a wrapped first line), and repeated Home in a text taller
// than the field keeps the caret's line in view.
// Real Orkumo (scroll-stick.sh with E2E=this file: isolated instance, stub agent), real keyboard.
// Prints value/caret and field scrollTop per key (the measurement), exits 1 on any FAIL.
// Usage: PW=<playwright package> E2E=scripts/review/home-history-e2e.cjs bash scripts/review/scroll-stick.sh
const { chromium } = require(process.env.PW || 'playwright');
const fs = require('fs');
const path = require('path');
const [BASE, , OUT] = process.argv.slice(2);
if (!BASE || !OUT) throw new Error('usage: home-history-e2e.cjs <baseUrl> <transcript> <outDir>');
fs.mkdirSync(OUT, { recursive: true });
let fails = 0;
const check = (name, ok, detail = '') => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
};

(async () => {
  const browser = await chromium.launch();
  const p = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const shot = (name) => p.screenshot({ path: path.join(OUT, `${name}.png`) });

  await p.goto(`${BASE}/agents`);
  await p.getByText('Scroll test', { exact: true }).first().waitFor({ timeout: 30000 });
  await p.getByText('Scroll test', { exact: true }).first().dblclick();
  const uiView = p.getByRole('button', { name: 'UI view', exact: true });
  await p.waitForTimeout(2000);
  if (await uiView.count()) await uiView.first().click();
  const box = p.locator('[data-chat-pane] textarea').first();
  await box.waitFor({ timeout: 30000 });
  await p
    .locator('[data-chat-pane] [role=log] [data-chat-key]')
    .nth(30)
    .waitFor({ timeout: 30000 });

  const look = () =>
    box.evaluate((el) => {
      const cs = getComputedStyle(el);
      const lh = parseFloat(cs.lineHeight);
      const line = el.value.slice(0, el.selectionStart).split('\n').length - 1;
      const caretTop = parseFloat(cs.paddingTop) + line * lh;
      return {
        value: el.value,
        caret: el.selectionStart,
        top: Math.round(el.scrollTop),
        client: el.clientHeight,
        height: el.scrollHeight,
        line,
        visible:
          caretTop >= el.scrollTop - 1 && caretTop + lh <= el.scrollTop + el.clientHeight + 1,
      };
    });
  const caretTo = (pos) =>
    box.evaluate((el, pos) => {
      el.focus();
      el.setSelectionRange(pos, pos);
    }, pos);

  // (a) history: the field holds one long first line that wraps over several rows
  await box.click();
  await box.fill('');
  await box.press('ArrowUp');
  const recalled = (await look()).value;
  console.log(`empty field, ArrowUp → ${JSON.stringify(recalled.slice(0, 40))}`);
  check('empty field: ArrowUp takes the previous message', recalled.length > 0);

  const LONG = Array.from({ length: 40 }, (_, i) => `word${i}`)
    .join(' ')
    .repeat(3);
  await box.fill(LONG);
  const rows = await box.evaluate((el) =>
    Math.round(el.scrollHeight / parseFloat(getComputedStyle(el).lineHeight))
  );
  console.log(`long first line: ${LONG.length} chars, ~${rows} rows`);
  check('the first line wraps', rows >= 3, `~${rows} rows`);
  for (const [name, pos] of [
    ['caret at the end of the wrapped first line', LONG.length],
    ['caret mid-line, second row', Math.floor(LONG.length / 2)],
    ['caret on line 1 at column 5', 5],
  ]) {
    await box.fill(LONG);
    await caretTo(pos);
    await box.press('ArrowUp');
    await p.waitForTimeout(150);
    const g = await look();
    console.log(`${name.padEnd(42)} caret ${pos} → ${g.caret}, value kept=${g.value === LONG}`);
    check(`${name}: ArrowUp keeps the text`, g.value === LONG);
  }
  await box.fill(LONG);
  await caretTo(0);
  await box.press('ArrowUp');
  await p.waitForTimeout(150);
  const atStart = await look();
  console.log(
    `caret at line 1, column 1               value now ${JSON.stringify(atStart.value.slice(0, 40))}`
  );
  check('caret at line 1, column 1: ArrowUp takes the previous message', atStart.value !== LONG);

  // (b) Home again and again from the end of a text taller than the field
  const LINES = Array.from({ length: 40 }, (_, i) => `line ${i + 1} of the text`).join('\n');
  await box.fill(LINES);
  await caretTo(LINES.length);
  await box.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await p.waitForTimeout(150);
  const start = await look();
  console.log(
    `start  scrollTop=${start.top} scrollHeight=${start.height} clientHeight=${start.client} caretLine=${start.line}`
  );
  check('field holds more than it shows', start.height > start.client + 200);
  const hidden = [];
  for (let i = 1; i <= 40; i++) {
    await box.press('Home');
    await p.waitForTimeout(60);
    const g = await look();
    if (i % 5 === 0 || !g.visible)
      console.log(
        `Home x${String(i).padEnd(3)} scrollTop=${g.top} caretLine=${g.line} visible=${g.visible}`
      );
    if (!g.visible) hidden.push(`x${i}:line ${g.line}`);
    if (i === 30) await shot('home-30');
  }
  const end = await look();
  check(
    'repeated Home: the caret line stays in view',
    hidden.length === 0,
    hidden.slice(0, 5).join(', ') || 'all visible'
  );
  check('repeated Home reaches the start', end.caret === 0, `caret ${end.caret}`);

  check('no page errors', errors.length === 0, errors.join(' | '));
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  await browser.close();
  process.exit(fails ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
