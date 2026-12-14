// I-07 e2e: Claude pane replays a real /btw screen, capture stores it, every entry point opens the BTW tab
const { chromium } = require('playwright');
const url = process.argv[2];
const out = process.argv[3];
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1800, height: 1000 }, recordVideo: { dir: out + '/video', size: { width: 1800, height: 1000 } } });
  const page = await ctx.newPage();
  const errors = [];
  const failed = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  if (process.argv[4] === 'explore') {
    page.on('console', (m) => console.log('console', m.type(), m.text().slice(0, 200)));
    page.on('request', (r) => r.url().includes('/api/') && console.log('req', r.method(), r.url()));
    page.on('websocket', (w) => console.log('ws', w.url()));
  }
  let sessionArg = '';
  page.on('websocket', (w) => { const m = /session-id%22%2C%22([0-9a-f-]{36})/.exec(w.url()); if (m) sessionArg = m[1]; });
  page.on('pageerror', (e) => errors.push('pageerror ' + e.message));
  page.on('response', (r) => r.status() >= 400 && failed.push(`${r.status()} ${r.url()}`));
  await page.goto(url + '/#/agents', { waitUntil: 'networkidle' });
  await page.waitForTimeout(2000);
  await page.getByRole('button', { name: 'More: new agent, chat, issue or orchestrator' }).click();
  await page.getByText('New agent', { exact: false }).first().click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: out + '/01-new-agent.png' });
  await page.getByTitle('CLI the new agent or chat runs with').click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: out + '/02-cli-menu.png' });
  await page.getByRole('listbox', { name: 'Harness' }).getByText('Claude Code').click();
  await page.waitForTimeout(400);
  await page.getByLabel('Task description').click();
  console.log('secure', await page.evaluate(() => [isSecureContext, typeof crypto.randomUUID]));
  await page.keyboard.press('Meta+Enter');
  await page.waitForTimeout(300);
  await page.screenshot({ path: out + '/02b-after-submit.png' });
  await page.waitForTimeout(8000);
  await page.screenshot({ path: out + '/03-pane-replay.png' });
  const step = process.argv[4] || 'all';
  if (step === 'explore') {
    const els = await page.$$eval('button, input, textarea, [role=option], [role=menuitem]', (bs) =>
      bs.filter((b)=>b.offsetParent).map((b) => `${b.tagName} | ${b.getAttribute('aria-label') || ''} | ${b.getAttribute('title') || ''} | ${(b.textContent || '').trim().slice(0, 40)}`)
    );
    console.log(els.slice(-40).join('\n'));
  } else {
    const api = process.argv[5] || 'http://127.0.0.1:3801';
    const sid = sessionArg;
    console.log('session', sid);
    // 1. capture: BtwCapture stored the replayed overlay server-side
    let entries = [];
    for (let i = 0; i < 15 && !entries.length; i++) {
      entries = await (await fetch(`${api}/api/agents/btw/${sid}`)).json().then((j) => j.entries || j).catch(() => []);
      if (!entries.length) await page.waitForTimeout(1000);
    }
    console.log('stored entries', entries.length, JSON.stringify(entries[0] || {}).slice(0, 300));
    // 2. UI view of the same pane
    await page.getByRole('button', { name: 'UI view' }).first().click();
    await page.waitForTimeout(2500);
    await page.screenshot({ path: out + '/04-ui-view.png' });
    const btwBtn = page.getByTitle('Answers to /btw side questions in this session');
    const tabSelected = async (label) => {
      const tab = page.getByRole('tab', { name: /^BTW/ });
      await tab.waitFor({ timeout: 5000 });
      const sel = await tab.getAttribute('aria-selected');
      console.log(label, 'BTW tab aria-selected', sel);
      return sel === 'true';
    };
    const close = async () => {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
    };
    const results = {};
    // 3. button next to Artifacts
    console.log('btw button text', await btwBtn.textContent());
    await btwBtn.click();
    await page.waitForTimeout(800);
    results.button = await tabSelected('button');
    await page.screenshot({ path: out + '/05-btw-tab-button.png' });
    await close();
    // 4. shortcut Cmd+Shift+B
    await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {});
    await page.keyboard.press('Meta+Shift+B');
    await page.waitForTimeout(800);
    results.shortcut = await tabSelected('shortcut').catch(() => false);
    await page.screenshot({ path: out + '/06-btw-tab-shortcut.png' });
    await close();
    // 5. Cmd+P entry
    await page.keyboard.press('Meta+P');
    await page.waitForTimeout(600);
    await page.keyboard.type('Open BTW answers');
    await page.waitForTimeout(400);
    await page.screenshot({ path: out + '/07-cmdp-entry.png' });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(800);
    results.palette = await tabSelected('palette').catch(() => false);
    await page.screenshot({ path: out + '/08-btw-tab-palette.png' });
    await close();
    // 6. /btw typed in the chat composer
    const composer = page.locator('textarea:not([aria-label="Terminal input"])').last();
    await composer.click();
    await composer.fill('/btw what does the capture store?');
    await page.waitForTimeout(400);
    await page.screenshot({ path: out + '/09a-composer-btw.png' });
    await composer.press('Meta+Enter'); // chatSubmitKey default mod+enter
    await page.waitForTimeout(2500);
    console.log('composer after send', JSON.stringify(await composer.inputValue().catch(() => '?')));
    console.log('alerts', JSON.stringify(await page.locator('[role=alert]').allInnerTexts().catch(() => [])));
    const sid2 = sid;
    console.log('store after', await (await fetch('http://127.0.0.1:3801/api/agents/btw/' + sid2)).text());
    results.slashBtw = await tabSelected('/btw').catch(() => false);
    await page.screenshot({ path: out + '/09-btw-tab-slash.png' });
    console.log('results', JSON.stringify(results));
  }
  console.log('errors', errors);
  console.log('failed', failed);
  await ctx.close();
  await browser.close();
})();
