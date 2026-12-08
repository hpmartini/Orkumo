// Composer states on the real app (AC-5): loading = pane socket held before it opens, error = the
// socket closed under a typed draft. Screenshots + console. Run like composer-wysiwyg-e2e.cjs:
// PW=<playwright> E2E=scripts/review/composer-wysiwyg-states-e2e.cjs OUT=<dir> bash scripts/review/scroll-stick.sh
/* global document, getComputedStyle */
const { chromium } = require(process.env.PW || 'playwright');
const path = require('path');
const [BASE, , OUT] = process.argv.slice(2);
let fails = 0;
const check = (name, ok, detail) => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
};

(async () => {
  const browser = await chromium.launch();
  const p = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2 });
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  const known = (t) => t.startsWith('cdn.tailwindcss.com should not be used in production');
  p.on(
    'console',
    (m) =>
      ['error', 'warning'].includes(m.type()) &&
      !known(m.text()) &&
      errors.push(`${m.type()}: ${m.text()}`)
  );
  // the pane's PTY socket: held until released (loading), closed from the server side on demand (error)
  let release;
  const held = new Promise((r) => (release = r));
  let refuse = false;
  const routes = [];
  await p.routeWebSocket(/\/api\/pty/, async (ws) => {
    if (refuse) return ws.close();
    routes.push(ws);
    await held;
    if (refuse) return ws.close();
    ws.connectToServer();
  });

  await p.goto(`${BASE}/agents`);
  await p.getByText('Scroll test', { exact: true }).first().waitFor({ timeout: 30000 });
  await p.getByText('Scroll test', { exact: true }).first().dblclick();
  const uiView = p.getByRole('button', { name: 'UI view', exact: true });
  await p.waitForTimeout(2000);
  if (await uiView.count()) await uiView.first().click();
  const box = p.locator('[data-chat-pane] textarea').first();
  await box.waitFor({ timeout: 30000 });
  const mirror = p.locator('[data-chat-pane] [data-markdown-mirror]').first();
  const composer = box.locator('xpath=..');
  const shot = async (name) => {
    const b = await composer.boundingBox();
    await p.screenshot({
      path: path.join(OUT, `${name}.png`),
      clip: {
        x: Math.max(0, b.x - 20),
        y: Math.max(0, b.y - 40),
        width: b.width + 40,
        height: b.height + 60,
      },
    });
  };
  const state = () =>
    box.evaluate((el) => ({
      disabled: el.disabled,
      placeholder: el.placeholder,
      value: el.value,
      mirrorOpacity: getComputedStyle(
        document.querySelector('[data-chat-pane] [data-markdown-mirror]')
      ).opacity,
    }));

  // loading: the socket is not open yet
  await p.waitForTimeout(1000);
  const loading = await state();
  check(
    'loading: field waits (disabled, says why), layer empty',
    loading.disabled && !!loading.placeholder && (await mirror.textContent()) === '',
    JSON.stringify(loading)
  );
  await shot('wysiwyg-8-loading');

  // connected: a draft typed and rendered
  release();
  await p.waitForFunction(
    () => !document.querySelector('[data-chat-pane] textarea').disabled,
    null,
    { timeout: 15000 }
  );
  const draft = '# Entwurf\n\nBleibt **erhalten**, mit `code`';
  await box.click();
  for (const [i, line] of draft.split('\n').entries()) {
    if (i) await p.keyboard.press('Shift+Enter');
    await p.keyboard.type(line, { delay: 5 });
  }
  await p.waitForTimeout(300);
  check(
    'connected: draft rendered',
    (await mirror.locator('span').count()) > 3 && (await mirror.textContent()) === draft
  );

  // error: the server side drops the socket, every reconnect is refused
  refuse = true;
  for (const ws of routes) ws.close();
  await p.waitForFunction(
    () => document.querySelector('[data-chat-pane] textarea').disabled,
    null,
    { timeout: 15000 }
  );
  await p.waitForTimeout(300);
  const lost = await state();
  check(
    'error: socket lost, draft kept and rendered, faded',
    lost.disabled &&
      lost.value === draft &&
      (await mirror.textContent()) === draft &&
      (await mirror.locator('span').count()) > 3 &&
      lost.mirrorOpacity === '0.5',
    JSON.stringify(lost)
  );
  await shot('wysiwyg-9-connection-lost');

  // the socket closes are the scenario; anything else is a fault
  const other = errors.filter((e) => !/WebSocket/i.test(e));
  check(
    'console clean (beyond the forced socket close)',
    other.length === 0,
    [...errors].slice(0, 5).join(' | ')
  );
  await browser.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
