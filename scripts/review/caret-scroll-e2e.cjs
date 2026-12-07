/* global getComputedStyle */
// e2e caret-scroll: in a composer holding a list taller than the field, Enter (list continues)
// and Tab (list indents) keep the field's scroll at the caret instead of jumping to the end.
// Real Orkumo (scroll-stick.sh with E2E=this file: isolated instance, stub agent), real keyboard.
// Prints field scrollTop/scrollHeight/clientHeight/caret per key (the measurement), exits 1 on FAIL.
// Usage: PW=<playwright package> E2E=scripts/review/caret-scroll-e2e.cjs bash scripts/review/scroll-stick.sh
const { chromium } = require(process.env.PW || 'playwright');
const fs = require('fs');
const path = require('path');
const [BASE, , OUT] = process.argv.slice(2);
if (!BASE || !OUT) throw new Error('usage: caret-scroll-e2e.cjs <baseUrl> <transcript> <outDir>');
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

  const LIST = Array.from({ length: 40 }, (_, i) => `- item ${i + 1}`).join('\n');
  const PLAIN = LIST.replace('- item 13', 'plain 13');
  // field geometry; caret line = newlines before the caret (short items never wrap)
  const look = () =>
    box.evaluate((el) => {
      const cs = getComputedStyle(el);
      const lh = parseFloat(cs.lineHeight);
      const line = el.value.slice(0, el.selectionStart).split('\n').length - 1;
      const caretTop = parseFloat(cs.paddingTop) + line * lh;
      return {
        top: Math.round(el.scrollTop),
        height: el.scrollHeight,
        client: el.clientHeight,
        line,
        caretTop: Math.round(caretTop),
        visible:
          caretTop >= el.scrollTop - 1 && caretTop + lh <= el.scrollTop + el.clientHeight + 1,
        // the furthest a scroll needs to go to show the caret's line with the bottom padding
        need: Math.round(caretTop + lh + parseFloat(cs.paddingBottom) - el.clientHeight),
        lh,
        value: el.value,
      };
    });
  const fmt = (g) =>
    `scrollTop=${g.top} scrollHeight=${g.height} clientHeight=${g.client} caretLine=${g.line} caretTop=${g.caretTop} visible=${g.visible}`;
  // caret at the end of a line, field scrolled so that line is at the top or the bottom edge
  const place = (line, edge) =>
    box.evaluate(
      (el, [line, edge]) => {
        const lines = el.value.split('\n');
        const pos = lines.slice(0, line + 1).join('\n').length;
        el.focus();
        el.setSelectionRange(pos, pos);
        const cs = getComputedStyle(el);
        const lh = parseFloat(cs.lineHeight);
        const top = parseFloat(cs.paddingTop) + line * lh;
        el.scrollTop = edge === 'top' ? Math.max(0, top - lh) : top + lh - el.clientHeight;
      },
      [line, edge]
    );

  const cases = [
    ['Enter at line 3, field at its top', 2, 'top', 'Shift+Enter'],
    ['Tab at line 3, field at its top', 2, 'top', 'Tab'],
    ['Enter at line 20, mid-list', 19, 'top', 'Shift+Enter'],
    ['Tab at line 20, mid-list', 19, 'top', 'Tab'],
    ['Enter on the last visible line', 12, 'bottom', 'Shift+Enter'],
    // reference only: the browser's own newline (no list item) scrolls just its caret glyph in
    // (9 → 30 on v0.4.67, the line box stays cut); the composer shows the whole line and padding
    ['native Enter on the last visible line (reference)', 12, 'bottom', 'Shift+Enter', PLAIN],
  ];
  let n = 0;
  for (const [name, line, edge, key, text = LIST] of cases) {
    await box.fill(text);
    await p.waitForTimeout(200);
    await place(line, edge);
    await p.waitForTimeout(150);
    const before = await look();
    if (!n)
      check('field holds more than it shows', before.height > before.client + 200, fmt(before));
    await box.press(key);
    await p.waitForTimeout(200);
    const after = await look();
    after.edited = after.value !== before.value; // the list edit ran (Enter continued, Tab indented)
    console.log(`${name.padEnd(34)} before ${fmt(before)}`);
    console.log(`${''.padEnd(34)} after  ${fmt(after)}`);
    if (name.endsWith('(reference)')) continue;
    check(
      `${name}: caret stays in view, no jump`,
      after.edited &&
        after.line > 0 &&
        after.visible &&
        after.top <= Math.max(before.top, after.need) + 1,
      `scrollTop ${before.top} → ${after.top}, caret line ${before.line} → ${after.line}`
    );
    if (n++ === 0) await shot('caret-1-enter-at-top');
  }
  check('no page errors', errors.length === 0, errors.join(' | '));
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  await browser.close();
  process.exit(fails ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
