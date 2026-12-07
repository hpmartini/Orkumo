/* global document */
// e2e scroll-stick: the UI view of a pane keeps its place. Real Orkumo (scroll-stick.sh: isolated
// instance, stub agent, seeded transcript), real keyboard, mouse wheel and window resize.
//  at the end: after every key typed into the composer, after multi-line input, after each resize
//    and after new output appended to the transcript the log is still at its end (gap ≤ 2 px)
//  scrolled up (by the wheel): the first visible row and its offset stay (± 2 px) through the same
// Prints scrollTop/scrollHeight/clientHeight per event (the measurement), exits 1 on any FAIL.
// Usage: PW=<playwright package> node scripts/review/scroll-stick-e2e.cjs <baseUrl> <transcript> <outDir>
const { chromium } = require(process.env.PW || 'playwright');
const fs = require('fs');
const path = require('path');
const [BASE, TRANSCRIPT, OUT] = process.argv.slice(2);
if (!BASE || !TRANSCRIPT || !OUT)
  throw new Error('usage: scroll-stick-e2e.cjs <baseUrl> <transcript> <outDir>');
fs.mkdirSync(OUT, { recursive: true });
let fails = 0;
const check = (name, ok, detail = '') => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
};
let turn = 100;
const append = (text) => {
  const ts = new Date().toISOString();
  const base = {
    sessionId: path.basename(TRANSCRIPT, '.jsonl'),
    timestamp: ts,
    isSidechain: false,
  };
  fs.appendFileSync(
    TRANSCRIPT,
    JSON.stringify({
      ...base,
      type: 'assistant',
      uuid: `a${turn}`,
      message: { id: `msg_${turn++}`, role: 'assistant', content: [{ type: 'text', text }] },
    }) + '\n'
  );
};

(async () => {
  const browser = await chromium.launch();
  const p = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const shot = (name) => p.screenshot({ path: path.join(OUT, `${name}.png`) });
  // geometry of the main log and its first visible row
  const look = () =>
    p.evaluate(() => {
      const el = document.querySelector('[data-chat-pane] [role=log]');
      const top = el.getBoundingClientRect().top;
      const row = [...el.querySelectorAll('[data-chat-key]')].find(
        (r) => r.getBoundingClientRect().bottom > top
      );
      return {
        top: Math.round(el.scrollTop),
        height: el.scrollHeight,
        client: el.clientHeight,
        gap: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight),
        row: row?.getAttribute('data-chat-key'),
        offset: row ? Math.round(row.getBoundingClientRect().top - top) : null,
        input: document.querySelector('[data-chat-pane] textarea').offsetHeight,
      };
    });
  const fmt = (g) =>
    `scrollTop=${g.top} scrollHeight=${g.height} clientHeight=${g.client} gap=${g.gap} input=${g.input}`;

  await p.goto(`${BASE}/agents`);
  await p.getByText('Scroll test', { exact: true }).first().waitFor({ timeout: 30000 });
  await p.getByText('Scroll test', { exact: true }).first().dblclick();
  const uiView = p.getByRole('button', { name: 'UI view', exact: true });
  await p.waitForTimeout(2000);
  if (await uiView.count()) await uiView.first().click();
  await p
    .locator('[data-chat-pane] [role=log] [data-chat-key]')
    .nth(30)
    .waitFor({ timeout: 30000 });
  await p.waitForTimeout(1000);
  const box = p.locator('[data-chat-pane] textarea').first();
  await box.click();

  // 1 at the end
  console.log('start', fmt(await look()));
  await shot('1-end-before');
  const keys = [
    'a',
    'Shift+Enter',
    'b',
    'Shift+Enter',
    'c',
    'Shift+Enter',
    'd',
    'Shift+Enter',
    'e',
    'f',
  ];
  let worst = 0;
  for (const k of keys) {
    await box.press(k);
    await p.waitForTimeout(150);
    const g = await look();
    console.log(`key ${k.padEnd(11)}`, fmt(g));
    worst = Math.max(worst, g.gap);
  }
  check('at the end: typing and multi-line input keep the end', worst <= 2, `worst gap ${worst}px`);
  await shot('2-end-after-typing');
  // resize on its own: back to the end by the reader's wheel, the 5-line input stays
  const lb0 = await p.locator('[data-chat-pane] [role=log]').first().boundingBox();
  await p.mouse.move(lb0.x + lb0.width / 2, lb0.y + lb0.height / 2);
  await p.mouse.wheel(0, 5000);
  await p.waitForTimeout(800);
  const base = await look();
  console.log('wheel to end  ', fmt(base));
  check('back at the end before the resizes', base.gap <= 2, `gap ${base.gap}px`);
  await box.click();
  worst = 0;
  for (const [w, h] of [
    [1200, 900],
    [1400, 800],
    [1100, 700],
    [1400, 900],
  ]) {
    await p.setViewportSize({ width: w, height: h });
    await p.waitForTimeout(400);
    const g = await look();
    console.log(`resize ${w}x${h}`.padEnd(15), fmt(g));
    worst = Math.max(worst, g.gap);
  }
  check('at the end: window resize keeps the end', worst <= 2, `worst gap ${worst}px`);
  append('NEW OUTPUT AT THE END. ' + 'More text streamed by the agent. '.repeat(8));
  await p
    .getByText(/^NEW OUTPUT AT THE END/)
    .first()
    .waitFor({ timeout: 15000 });
  await p.waitForTimeout(500);
  let g = await look();
  console.log('new output    ', fmt(g));
  check('at the end: new output keeps the end', g.gap <= 2, `gap ${g.gap}px`);
  await shot('3-end-after-resize-output');

  // 2 scrolled up by the reader
  await box.fill('');
  await p.waitForTimeout(300);
  const log = p.locator('[data-chat-pane] [role=log]').first();
  const lb = await log.boundingBox();
  await p.mouse.move(lb.x + lb.width / 2, lb.y + lb.height / 2);
  await p.mouse.wheel(0, -1500);
  await p.waitForTimeout(800);
  const held = await look();
  console.log('scrolled up   ', fmt(held), `row=${held.row} offset=${held.offset}`);
  check('scrolled up by the wheel', held.gap > 200, `gap ${held.gap}px`);
  await shot('4-up-before');
  await box.click();
  const drift = [];
  const same = async (what) => {
    const n = await look();
    console.log(what.padEnd(14), fmt(n), `row=${n.row} offset=${n.offset}`);
    drift.push(n.row === held.row ? Math.abs(n.offset - held.offset) : Infinity);
  };
  for (const k of ['x', 'Shift+Enter', 'y', 'Shift+Enter', 'z', 'Shift+Enter', 'w']) {
    await box.press(k);
    await p.waitForTimeout(150);
    await same(`key ${k}`);
  }
  check(
    'scrolled up: typing keeps the first visible row',
    Math.max(...drift) <= 2,
    `drift ${drift.join(',')}`
  );
  drift.length = 0;
  for (const [w, h] of [
    [1400, 820],
    [1100, 900],
    [1400, 900],
  ]) {
    await p.setViewportSize({ width: w, height: h });
    await p.waitForTimeout(400);
    await same(`resize ${w}x${h}`);
  }
  check(
    'scrolled up: resize (height and width) keeps the first visible row',
    Math.max(...drift) <= 2,
    `drift ${drift.join(',')}`
  );
  drift.length = 0;
  append('LATER OUTPUT WHILE SCROLLED UP. ' + 'More text. '.repeat(8));
  await p.waitForTimeout(2500);
  await same('new output');
  check(
    'scrolled up: new output keeps the first visible row',
    Math.max(...drift) <= 2,
    `drift ${drift.join(',')}`
  );
  await shot('5-up-after');

  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  await browser.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
