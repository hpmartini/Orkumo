/* global document, navigator, requestAnimationFrame, PerformanceObserver, window, getComputedStyle */
// e2e composer code blocks: real Orkumo (scroll-stick.sh with E2E=this file: isolated instance, stub
// agent), real clipboard and keyboard. A pasted or typed ``` block shows as a block surface with
// faded fences (AC-1), the pane receives exactly the pasted text (AC-2), caret, click, arrows and
// selection stay on the glyphs (AC-3), open and multiple blocks (AC-5), 2,000-line paste (AC-6).
// BASELINE=1 runs only AC-6 (for the composer before this change). Exits 1 on any FAIL.
// Usage: PW=<playwright> E2E=scripts/review/composer-codebloecke-e2e.cjs bash scripts/review/scroll-stick.sh
const { chromium } = require(process.env.PW || 'playwright');
const { PNG } = require('pngjs');
const pixelmatch = require('pixelmatch').default ?? require('pixelmatch');
const fs = require('fs');
const path = require('path');
const [BASE, , OUT] = process.argv.slice(2);
fs.mkdirSync(OUT, { recursive: true });
let fails = 0;
const check = (name, ok, detail = '') => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
};
const BLOCK = 'Bitte prüfen:\n\n```bash\nnpm run build && npm test -- --watch=false\n\tgit log --oneline -5\n```\n\nDanach melden.';
const SENDS = [
  BLOCK,
  '```ts\n  const x = 1;   \n\n\n\treturn x;\n```',
  'zwei Blöcke\n\n```\nohne Sprache\n```\n\n~~~python\nprint("a")\n\n\tpass\n~~~',
  'offen:\n```sh\necho nie geschlossen\n\techo weiter',
  '```diff\n- alt\n+ neu\n```',
];
const LONG = '```ts\n' + Array.from({ length: 2000 }, (_, i) => `const value${i} = compute(${i}, "x"); // line ${i}`).join('\n') + '\n```';
const frames = (p) => p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2 });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  const known = (t) => t.startsWith('cdn.tailwindcss.com should not be used in production');
  p.on('console', (m) => ['error', 'warning'].includes(m.type()) && !known(m.text()) && errors.push(`${m.type()}: ${m.text()}`));
  const typed = [];
  p.on('websocket', (ws) => ws.on('framesent', (f) => {
    try { const msg = JSON.parse(f.payload); if (msg.type === 'input' && msg.data.startsWith('\x1b[200~')) typed.push(msg.data); } catch { /* not JSON */ }
  }));
  await p.goto(`${BASE}/agents`);
  await p.getByText('Scroll test', { exact: true }).first().waitFor({ timeout: 30000 });
  await p.getByText('Scroll test', { exact: true }).first().dblclick();
  await p.waitForTimeout(2000);
  const uiView = p.getByRole('button', { name: 'UI view', exact: true });
  if (await uiView.count()) await uiView.first().click();
  const box = p.locator('[data-chat-pane] textarea').first();
  await box.waitFor({ timeout: 30000 });
  const mirror = p.locator('[data-chat-pane] [data-markdown-mirror]').first();
  const composer = box.locator('xpath=..');
  const shot = async (name) => {
    const b = await composer.boundingBox();
    await p.screenshot({ path: path.join(OUT, `${name}.png`), clip: { x: Math.max(0, b.x - 20), y: Math.max(0, b.y - 40), width: b.width + 40, height: b.height + 60 } });
  };
  const clear = async () => { await box.click(); await p.keyboard.press('ControlOrMeta+a'); await p.keyboard.press('Delete'); };
  const paste = async (text) => {
    await clear();
    await p.evaluate((t) => navigator.clipboard.writeText(t), text);
    await p.keyboard.press('ControlOrMeta+v');
    await p.waitForFunction((n) => document.querySelector('[data-chat-pane] textarea').value.length === n, text.length);
  };
  const bands = () => mirror.locator('[data-code-band]').count();
  const SEND = (await box.getAttribute('placeholder')).includes('Ctrl+Enter') ? 'ControlOrMeta+Enter' : 'Enter';

  // AC-6 first (fresh page): paste 2,000 lines, time to the field's frame and to the styled layer
  await p.evaluate(() => { window.__long = 0; new PerformanceObserver((l) => l.getEntries().forEach((e) => (window.__long = Math.max(window.__long, e.duration)))).observe({ type: 'longtask', buffered: false }); });
  const runs = [];
  for (let i = 0; i < 3; i++) {
    await clear();
    await p.evaluate((t) => navigator.clipboard.writeText(t), LONG);
    await p.evaluate(() => (window.__long = 0));
    const t0 = Date.now();
    await p.keyboard.press('ControlOrMeta+v');
    await p.waitForFunction((n) => document.querySelector('[data-chat-pane] textarea').value.length === n, LONG.length);
    await frames(p);
    const field = Date.now() - t0;
    await p.waitForFunction(() => document.querySelectorAll('[data-chat-pane] [data-markdown-mirror] span').length > 1, null, { timeout: 10000 });
    await frames(p);
    runs.push({ field, styled: Date.now() - t0, longtask: Math.round(await p.evaluate(() => window.__long)) });
  }
  const keys = [];
  for (let i = 0; i < 10; i++) { const t0 = Date.now(); await p.keyboard.type('x'); await frames(p); keys.push(Date.now() - t0); }
  keys.sort((a, b) => a - b);
  console.log(`AC-6 paste ${LONG.split('\n').length} lines / ${LONG.length} chars: ${runs.map((r) => `field ${r.field} ms, styled ${r.styled} ms, longest task ${r.longtask} ms`).join(' | ')}; key to frame median ${keys[5]} ms`);
  const med = runs.map((r) => r.styled).sort((a, b) => a - b)[1];
  check('AC-6 first (cold) paste styled within 1,000 ms', runs[0].styled < 1000, `${runs[0].styled} ms`);
  check('AC-6 2,000-line paste styled within 1,000 ms (median)', med < 1000, `${med} ms`);
  check('AC-6 typing in the long block: key to frame median < 100 ms', keys[5] < 100, `${keys.join('/')} ms`);
  if (process.env.BASELINE) { await browser.close(); process.exit(fails ? 1 : 0); }
  check('AC-6 long block keeps its surface while typing', (await bands()) === 1);
  await shot('ac6-long-block');

  // AC-1 pasted: one surface over the block's rows, full width, fences faded, language tinted
  await paste(BLOCK);
  await p.waitForTimeout(300);
  await shot('ac1-pasted');
  const look = await mirror.evaluate((m) => {
    const band = m.querySelector('[data-code-band]');
    const span = (t) => [...m.querySelectorAll('span')].find((s) => s.textContent === t);
    const fence = [...m.querySelectorAll('span')].find((s) => s.textContent.startsWith('```'));
    const b = band?.getBoundingClientRect();
    const layer = m.getBoundingClientRect();
    return {
      bands: m.querySelectorAll('[data-code-band]').length,
      bg: band ? getComputedStyle(band).backgroundColor : null,
      bandWidth: b ? b.width / layer.width : 0,
      bandRows: b ? Math.round(b.height / 24) : 0,
      fenceOpacity: fence ? Number(getComputedStyle(fence).opacity) : 1,
      lang: span('bash') ? getComputedStyle(span('bash')).color : null,
      codeColor: getComputedStyle(m.firstElementChild).color,
      text: m.textContent,
    };
  });
  console.log('look', JSON.stringify({ ...look, text: undefined }));
  check('AC-1 pasted block: one surface', look.bands === 1 && look.bg && look.bg !== 'rgba(0, 0, 0, 0)');
  check('AC-1 surface full width, 4 rows (fence, 2 code, fence)', look.bandWidth > 0.95 && look.bandRows === 4, `${look.bandWidth.toFixed(2)} wide, ${look.bandRows} rows`);
  check('AC-1 fences faded, language tinted', look.fenceOpacity < 1 && !!look.lang && look.lang !== look.codeColor, `${look.lang} vs ${look.codeColor}`);
  check('AC-1 layer text = field text', look.text === (await box.inputValue()));
  // typed: the surface appears with the closing fence's row
  await clear();
  for (const [i, line] of ['Kurz:', '```js', 'const a = 1;', '```'].entries()) {
    if (i) await p.keyboard.press('Shift+Enter');
    await p.keyboard.type(line, { delay: 5 });
  }
  await p.waitForTimeout(300);
  await shot('ac1-typed');
  check('AC-1 typed block: one surface', (await bands()) === 1);

  // AC-3: layer glyphs on the field's glyphs (pixels), a long wrapped line, a tab, scrolled
  const align = async (label) => {
    const pixels = async () => PNG.sync.read(await p.screenshot({ clip: await box.boundingBox() }));
    await p.addStyleTag({ content: '.cb-probe textarea{caret-color:transparent!important} .cb-probe [data-code-band]{visibility:hidden}' });
    await composer.evaluate((c) => c.classList.add('cb-probe'));
    await mirror.evaluate((m) => { const t = m.firstElementChild; const plain = t.cloneNode(false); plain.textContent = t.textContent; plain.style.color = '#fff'; plain.style.position = 'absolute'; plain.style.inset = '0'; plain.dataset.probe = '1'; t.style.visibility = 'hidden'; m.append(plain); });
    const layer = await pixels();
    await mirror.evaluate((m) => (m.style.visibility = 'hidden'));
    await box.evaluate((el) => (el.style.color = '#fff'));
    const field = await pixels();
    await box.evaluate((el) => (el.style.color = ''));
    await mirror.evaluate((m) => { m.querySelector('[data-probe]').remove(); m.style.visibility = ''; m.firstElementChild.style.visibility = ''; });
    await composer.evaluate((c) => c.classList.remove('cb-probe'));
    const diff = pixelmatch(field.data, layer.data, null, field.width, field.height, { threshold: 0.1 });
    check(`AC-3 ${label}: layer glyphs on the field's glyphs`, diff / (field.width * field.height) < 0.002, `${diff} of ${field.width * field.height} px differ`);
    const moved = await mirror.evaluate((m) => {
      const t = m.firstElementChild;
      const rects = (root) => { const out = []; const w = document.createTreeWalker(root, 4); for (let n = w.nextNode(); n; n = w.nextNode()) for (let i = 0; i < n.length; i++) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); const c = r.getClientRects()[0]; out.push(c ? [c.left, c.top] : null); } return out; };
      const styled = rects(t);
      const plain = t.cloneNode(false); plain.textContent = t.textContent; plain.style.position = 'absolute'; plain.style.inset = '0'; plain.style.visibility = 'hidden'; m.append(plain);
      const flat = rects(plain); plain.remove();
      let max = 0; styled.forEach((s, i) => { const q = flat[i]; if (s && q) max = Math.max(max, Math.abs(s[0] - q[0]), Math.abs(s[1] - q[1])); });
      return max;
    });
    check(`AC-3 ${label}: styling moves no glyph`, moved < 0.5, `max ${moved.toFixed(2)} px`);
  };
  const WRAP = 'Vorher\n\n```sh\n' + 'curl -sS https://example.com/api/v1/items?filter=' + 'abc'.repeat(60) + '\n\tTab-Zeile\n```\nnachher';
  await paste(WRAP);
  await p.waitForTimeout(300);
  await align('wrapped line + tab');
  // click on a glyph in the block puts the caret before it
  const clicks = [];
  for (const needle of ['curl', 'Tab-Zeile', 'nachher', 'bash'.slice(0, 0) || 'sh\n']) {
    const at = WRAP.indexOf(needle) + (needle === 'sh\n' ? 0 : 1);
    const xy = await mirror.evaluate((m, i) => { const w = document.createTreeWalker(m.firstElementChild, 4); let off = 0; for (let n = w.nextNode(); n; n = w.nextNode()) { if (i < off + n.length) { const r = document.createRange(); r.setStart(n, i - off); r.setEnd(n, i - off + 1); const c = r.getClientRects()[0]; return { x: c.left + 1, y: c.top + c.height / 2 }; } off += n.length; } return null; }, at);
    await p.mouse.click(xy.x, xy.y);
    clicks.push([at, await box.evaluate((el) => el.selectionStart)]);
  }
  check('AC-3 click on a glyph sets the caret before it', clicks.every(([a, b]) => a === b), JSON.stringify(clicks));
  // arrows and Shift+arrows inside the block: the selection is the layer's characters
  const start = WRAP.indexOf('Tab-Zeile');
  await box.evaluate((el, i) => el.setSelectionRange(i, i), start);
  await p.keyboard.press('ArrowRight');
  await p.keyboard.press('Shift+ArrowRight');
  await p.keyboard.press('Shift+ArrowRight');
  await p.keyboard.press('Shift+ArrowRight');
  const sel = await box.evaluate((el) => [el.selectionStart, el.selectionEnd, el.value.slice(el.selectionStart, el.selectionEnd)]);
  check('AC-3 arrow + Shift+arrow select inside the block', sel[0] === start + 1 && sel[2] === 'ab-', JSON.stringify(sel));
  await box.evaluate((el, i) => el.setSelectionRange(i, i), WRAP.indexOf('```\nnachher'));
  await p.keyboard.press('ArrowDown');
  check('AC-3 arrow down leaves the block onto the next row', (await box.evaluate((el) => el.selectionStart)) === WRAP.indexOf('nachher'));
  await shot('ac3-wrapped-tab');
  // scrolled: a long block, field scrolled half
  await paste(Array.from({ length: 40 }, (_, i) => (i % 13 === 0 ? '```' : `\tzeile ${i} mit etwas Code();`)).join('\n'));
  await box.evaluate((el) => (el.scrollTop = el.scrollHeight / 2));
  await p.waitForTimeout(300);
  await align('scrolled field');
  await shot('ac3-scrolled');

  // AC-5: an open fence runs to the end; several blocks get one surface each
  await paste(SENDS[3]);
  await p.waitForTimeout(300);
  await shot('ac5-open-fence');
  check('AC-5 open fence: one surface to the end', (await bands()) === 1);
  await paste(SENDS[2]);
  await p.waitForTimeout(300);
  await shot('ac5-two-blocks');
  check('AC-5 two blocks: two surfaces', (await bands()) === 2);
  await align('two blocks');

  // AC-2: what the pane receives is the pasted text, byte for byte (only the paste brackets around)
  for (const [i, text] of SENDS.entries()) {
    await paste(text);
    await p.waitForTimeout(100);
    const n = typed.length;
    await p.keyboard.press(SEND);
    await p.waitForTimeout(400);
    const got = typed.length > n ? typed.at(-1) : null;
    check(`AC-2 sent = pasted, byte equal (${i + 1})`, got === `\x1b[200~${text}\x1b[201~`, JSON.stringify(got?.slice(6, 60)));
  }
  check('console clean', errors.length === 0, errors.slice(0, 5).join(' | '));
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  await browser.close();
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
