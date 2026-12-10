/* global document, navigator, requestAnimationFrame, performance */
// Probe for composer code blocks (vorher): a pasted ``` block in the UI view's input, the caret
// offset a monospace block would cause in the textarea overlay, and the 2,000-line paste time.
// Usage: PW=<playwright> E2E=scripts/review/composer-codebloecke-probe.cjs bash scripts/review/scroll-stick.sh
const { chromium } = require(process.env.PW || 'playwright');
const fs = require('fs');
const path = require('path');
const [BASE, , OUT] = process.argv.slice(2);
fs.mkdirSync(OUT, { recursive: true });
const TAG = process.env.TAG || 'vorher';
const BLOCK = 'Bitte prüfen:\n\n```bash\nnpm run build && npm test -- --watch=false\n\tgit log --oneline -5\n```\n\nDanach melden.';
const LONG = '```ts\n' + Array.from({ length: 2000 }, (_, i) => `const value${i} = compute(${i}, "x"); // line ${i}`).join('\n') + '\n```';

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2 });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  const p = await ctx.newPage();
  await p.goto(`${BASE}/agents`);
  await p.getByText('Scroll test', { exact: true }).first().waitFor({ timeout: 30000 });
  await p.getByText('Scroll test', { exact: true }).first().dblclick();
  await p.waitForTimeout(2000);
  const uiView = p.getByRole('button', { name: 'UI view', exact: true });
  if (await uiView.count()) await uiView.first().click();
  const box = p.locator('[data-chat-pane] textarea').first();
  await box.waitFor({ timeout: 30000 });
  const composer = box.locator('xpath=..');
  const shot = async (name) => {
    const b = await composer.boundingBox();
    await p.screenshot({ path: path.join(OUT, `${name}.png`), clip: { x: Math.max(0, b.x - 20), y: Math.max(0, b.y - 40), width: b.width + 40, height: b.height + 60 } });
  };
  const paste = async (text) => {
    await box.click();
    await p.keyboard.press('ControlOrMeta+a');
    await p.keyboard.press('Delete');
    await p.evaluate((t) => navigator.clipboard.writeText(t), text);
    const t0 = Date.now();
    await p.keyboard.press('ControlOrMeta+v');
    await p.waitForFunction((n) => document.querySelector('[data-chat-pane] textarea').value.length === n, text.length);
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    return Date.now() - t0;
  };
  await paste(BLOCK);
  await p.waitForTimeout(400);
  await shot(`codeblock-${TAG}-paste`);
  console.log('value equal', (await box.inputValue()) === BLOCK);
  // a monospace block in the overlay: how far its glyphs sit off the field's (caret) positions
  const off = await p.evaluate(() => {
    const ta = document.querySelector('[data-chat-pane] textarea');
    const text = ta.parentElement.querySelector('[data-markdown-mirror]').firstElementChild;
    const probe = text.cloneNode(true);
    probe.textContent = '';
    const lines = ta.value.split('\n');
    let inCode = false;
    lines.forEach((l, i) => {
      const fence = /^```/.test(l);
      const s = document.createElement('span');
      if (inCode || fence) s.style.fontFamily = 'ui-monospace, SFMono-Regular, Menlo, monospace';
      s.textContent = l + (i < lines.length - 1 ? '\n' : '');
      probe.append(s);
      if (fence) inCode = !inCode;
    });
    probe.style.position = 'absolute'; probe.style.inset = '0'; probe.style.visibility = 'hidden';
    text.parentElement.append(probe);
    const rects = (root) => { const out = []; const w = document.createTreeWalker(root, 4); for (let n = w.nextNode(); n; n = w.nextNode()) for (let i = 0; i < n.length; i++) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); const c = r.getClientRects()[0]; out.push(c ? c.left : null); } return out; };
    const plain = text.cloneNode(true); plain.textContent = ta.value; plain.style.position = 'absolute'; plain.style.inset = '0'; plain.style.visibility = 'hidden'; text.parentElement.append(plain);
    const a = rects(plain), b = rects(probe); plain.remove(); probe.remove();
    let max = 0; a.forEach((x, i) => { if (x != null && b[i] != null) max = Math.max(max, Math.abs(x - b[i])); });
    return max;
  });
  console.log(`monospace in overlay: max caret offset ${off.toFixed(1)} px`);
  const runs = [];
  for (let i = 0; i < 3; i++) runs.push(await paste(LONG));
  await p.waitForTimeout(600);
  const t1 = Date.now();
  for (let i = 0; i < 5; i++) { await p.keyboard.type('x'); await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); }
  console.log(`paste 2000 lines (${LONG.length} chars): ${runs.join('/')} ms; 5 keys after: ${Date.now() - t1} ms`);
  await shot(`codeblock-${TAG}-long`);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
