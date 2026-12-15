/**
 * Browser-like navigation for the embedded preview (BrowserView) (#182):
 * reload and history shortcuts stay inside the view, and every navigation
 * reports url + history state to the renderer.
 *
 * Mouse side buttons need no code: Chromium navigates on button 3/4 by itself
 * (scripts/review/182-smoke.mjs checks that). Mouse tools on macOS often send the
 * browser shortcuts Cmd+[ / Cmd+] instead, which the view did not handle.
 */

/** 'reload' | 'back' | 'forward' | null for a before-input-event input */
export function viewShortcut(input, platform = process.platform) {
  if (input.type !== 'keyDown') return null;
  if (input.key === 'F5') return 'reload';
  const mac = platform === 'darwin';
  const mod = mac ? input.meta : input.control;
  if (mod && !input.alt && input.key.toLowerCase() === 'r') return 'reload';
  // Chrome's history shortcuts; Cmd+Arrow stays with text editing on macOS
  if (mac && input.meta && !input.alt && !input.control) {
    if (input.key === '[') return 'back';
    if (input.key === ']') return 'forward';
  }
  if (!mac && input.alt && !input.control && !input.meta) {
    if (input.key === 'ArrowLeft') return 'back';
    if (input.key === 'ArrowRight') return 'forward';
  }
  return null;
}

/**
 * Orkumo's own configurable chords (split, new browser tab): keys typed into the view never reach
 * the renderer, so the view hands these over instead of keeping them. The renderer sends the
 * current bindings (`setAppChords`); only chords with Cmd/Ctrl, plain keys stay with the page.
 */
let appChords = [];
const MAX_APP_CHORDS = 32;

/** Replaces the forwarded chords; anything not shaped like { id, key, ...modifier flags } is dropped */
export function setAppChords(list) {
  if (!Array.isArray(list)) return;
  appChords = list
    .filter(
      (c) =>
        c &&
        typeof c.id === 'string' &&
        typeof c.key === 'string' &&
        c.key.length > 0 &&
        c.key.length <= 32 &&
        (c.meta === true || c.ctrl === true)
    )
    .slice(0, MAX_APP_CHORDS)
    .map((c) => ({
      id: c.id,
      key: c.key.toLowerCase(),
      meta: c.meta === true,
      ctrl: c.ctrl === true,
      alt: c.alt === true,
      shift: c.shift === true,
    }));
}

/** Id of the forwarded chord `input` is, else null; Cmd means Ctrl off macOS (like the renderer) */
export function appChord(input, chords = appChords, platform = process.platform) {
  if (input.type !== 'keyDown') return null;
  const mac = platform === 'darwin';
  const hit = chords.find((c) => {
    if (input.key.toLowerCase() !== c.key) return false;
    if (!!input.alt !== c.alt || !!input.shift !== c.shift) return false;
    if (mac) return !!input.meta === c.meta && !!input.control === c.ctrl;
    return !!input.control === (c.meta || c.ctrl) && !input.meta;
  });
  return hit ? hit.id : null;
}

/** Back/forward; a no-op at either end of the history */
export function goHistory(webContents, direction) {
  const history = webContents.navigationHistory;
  if (direction === 'back' && history.canGoBack()) history.goBack();
  else if (direction === 'forward' && history.canGoForward()) history.goForward();
}

/** The page and history state a view reports to its pane */
export function navState(webContents) {
  const history = webContents.navigationHistory;
  return {
    url: webContents.getURL(),
    canGoBack: history.canGoBack(),
    canGoForward: history.canGoForward(),
  };
}

/**
 * Wire one view's webContents; send(state) reports { url, canGoBack, canGoForward },
 * onAppChord(id) gets the app's own chords typed inside the view
 */
export function wireBrowserViewNav(webContents, send, platform = process.platform, onAppChord) {
  webContents.on('before-input-event', (event, input) => {
    const chord = onAppChord && appChord(input, appChords, platform);
    if (chord) {
      event.preventDefault();
      onAppChord(chord);
      return;
    }
    const action = viewShortcut(input, platform);
    if (!action) return;
    // preventDefault also stops the menu accelerator (Cmd+R would reload the whole app)
    event.preventDefault();
    if (action === 'reload') webContents.reload();
    else goHistory(webContents, action);
  });

  const report = () => send(navState(webContents));
  webContents.on('did-navigate', report);
  webContents.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
    if (isMainFrame) report();
  });
}

/**
 * Where a window.open from the view goes: 'popup' (a sized window.open: OAuth/Google
 * Identity popups post their result to window.opener, so they need a real child
 * window; loaded into the view, accounts.google.com/gsi/transform stays white),
 * 'view' (target=_blank links), 'system' (Cmd/Ctrl+click and middle click), or null
 * (non-http, blocked).
 * Chromium reports exactly those two gestures as 'background-tab'; a plain click on a
 * target=_blank link is 'foreground-tab' and stays in the view (E-49 is open: not touched here).
 */
export function windowOpenTarget({ url, disposition }, route) {
  if (route(url) !== 'renderer') return null;
  if (disposition === 'background-tab') return 'system';
  return disposition === 'new-window' ? 'popup' : 'view';
}

/**
 * Wire window.open for one view; returns the live set of its popup windows (the
 * caller closes them with the view). route(url) is validation.js windowOpenRoute,
 * openExternal(url) opens the system browser.
 */
// Sign-in needs one popup; a few more cover multi-step flows, a page cannot flood the screen
const MAX_POPUPS = 3;

export function wireViewPopups(webContents, { parent, partition, route, openExternal }) {
  const popups = new Set();
  webContents.setWindowOpenHandler((details) => {
    const target = windowOpenTarget(details, route);
    if (target === 'view') webContents.loadURL(details.url).catch(() => {});
    if (target === 'system') Promise.resolve(openExternal?.(details.url)).catch(() => {});
    if (target !== 'popup' || popups.size >= MAX_POPUPS) return { action: 'deny' };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        parent,
        autoHideMenuBar: true,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          partition,
        },
      },
    };
  });
  webContents.on('did-create-window', (popup) => {
    popups.add(popup);
    popup.on('closed', () => popups.delete(popup));
    // No address bar: the title names the origin, so a page cannot pose as another site
    const showOrigin = (event) => {
      event?.preventDefault();
      const url = popup.webContents.getURL();
      if (url) popup.setTitle(`${new URL(url).host} - ${popup.webContents.getTitle()}`);
    };
    popup.webContents.on('page-title-updated', showOrigin);
    popup.webContents.on('did-navigate', () => showOrigin());
    popup.webContents.on('will-navigate', (event, url) => {
      if (route(url) !== 'renderer') event.preventDefault();
    });
    // A popup's own window.open stays inside the popup
    popup.webContents.setWindowOpenHandler(({ url }) => {
      if (route(url) === 'renderer') popup.webContents.loadURL(url).catch(() => {});
      return { action: 'deny' };
    });
  });
  return popups;
}
