// Electron main for scripts/review/ac1-e2e.mjs: a window with a BrowserView wired through the real
// wireViewPopups exactly like electron/main.js. The runner drives it via electronApp.evaluate and
// stubs shell.openExternal first, so no real browser ever opens.
import { app, BrowserWindow, BrowserView, shell } from 'electron';
import { wireViewPopups } from '../../electron/browserViewNav.js';
import { windowOpenRoute } from '../../electron/validation.js';

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 900, height: 700, show: true });
  await win.loadURL('data:text/html,<title>shell</title>app shell');
  const view = new BrowserView({
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      partition: 'ac1',
    },
  });
  wireViewPopups(view.webContents, {
    parent: win,
    partition: 'ac1',
    route: windowOpenRoute,
    // same glue as main.js; shell.openExternal is looked up at call time so the runner's stub applies
    openExternal: (url) => shell.openExternal(url),
  });
  win.addBrowserView(view);
  view.setBounds({ x: 0, y: 0, width: 900, height: 700 });
  globalThis.__view = view;
  globalThis.__ready = true;
});
