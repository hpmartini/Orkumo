// AC-1 e2e: Cmd/Ctrl+click and middle click on a link in the embedded browser view open the
// system browser; a plain click (also on target=_blank) stays in the view.
// Run: node scripts/review/ac1-e2e.mjs   (own userData dir and port, never touches a running Orkumo)
import { _electron } from 'playwright';
import { createServer } from 'http';
import os from 'os';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const electronBin = createRequire(import.meta.url)('electron');

const here = path.dirname(fileURLToPath(import.meta.url));
const mac = process.platform === 'darwin';
const mod = mac ? 'meta' : 'control';
// CDP modifier bitmask: Ctrl 2, Meta 4
const MOD = mac ? 4 : 2;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = createServer((req, res) => {
  res.setHeader('content-type', 'text/html');
  if (req.url === '/') {
    // each link is a 50px band so click coordinates are deterministic
    res.end(`<!doctype html><title>start</title><style>body{margin:0}a{display:block;height:50px;line-height:50px}</style>
<a id=plain href="/plain">plain</a>
<a id=blank target=_blank href="/blank">blank</a>
<a id=cmd href="/cmd">cmd</a>
<a id=middle href="/middle">middle</a>
<a id=cmdblank target=_blank href="/cmdblank">cmdblank</a>`);
  } else res.end(`<!doctype html><title>${req.url}</title>page ${req.url}`);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-ac1-'));
// ELECTRON_RUN_AS_NODE is set in agent shells: the app would exit silently
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const app = await _electron.launch({
  executablePath: electronBin,
  env,
  args: [`--user-data-dir=${userData}`, path.join(here, 'ac1-main.mjs')],
});
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
};

try {
  await app.evaluate(async ({ shell }) => {
    globalThis.__ext = [];
    shell.openExternal = async (url) => void globalThis.__ext.push(url);
    while (!globalThis.__ready) await new Promise((r) => setTimeout(r, 50));
  });
  const viewUrl = () => app.evaluate(() => globalThis.__view.webContents.getURL());
  const external = () => app.evaluate(() => globalThis.__ext.slice());
  const reset = async () => {
    await app.evaluate(async (_e, url) => {
      globalThis.__ext.length = 0;
      await globalThis.__view.webContents.loadURL(url);
    }, `${base}/`);
  };
  // Native input via CDP: sendInputEvent drops the Cmd modifier on mouse events
  const click = (index, { button = 'left', modifiers = 0 } = {}) =>
    app.evaluate(
      async (_e, a) => {
        const wc = globalThis.__view.webContents;
        wc.focus();
        if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
        const ev = {
          x: 100,
          y: 25 + 50 * a.index,
          button: a.button,
          modifiers: a.modifiers,
          clickCount: 1,
        };
        await wc.debugger.sendCommand('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          ...ev,
          clickCount: 0,
        });
        for (const type of ['mousePressed', 'mouseReleased']) {
          await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...ev });
        }
      },
      { index, button, modifiers }
    );

  const cases = [
    // [name, link index, click options, expected external, expected view url]
    ['plain click stays in the view', 0, {}, [], '/plain'],
    ['plain click on target=_blank stays in the view (E-49 unchanged)', 1, {}, [], '/blank'],
    [`${mod}+click opens the system browser`, 2, { modifiers: MOD }, ['/cmd'], '/'],
    ['middle click opens the system browser', 3, { button: 'middle' }, ['/middle'], '/'],
    [
      `${mod}+click on target=_blank opens the system browser`,
      4,
      { modifiers: MOD },
      ['/cmdblank'],
      '/',
    ],
  ];
  for (const [name, index, opts, ext, viewPath] of cases) {
    await reset();
    await click(index, opts);
    await sleep(1800);
    const got = await external();
    const url = await viewUrl();
    check(
      name,
      JSON.stringify(got) === JSON.stringify(ext.map((p) => base + p)) && url === base + viewPath,
      `external=${JSON.stringify(got)} view=${url}`
    );
  }
} catch (e) {
  check(`error: ${e.message}`, false);
}

const failed = results.filter((ok) => !ok).length;
console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
await app.close().catch(() => {});
server.closeAllConnections();
server.close();
fs.rmSync(userData, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
