/**
 * Watches the main window's renderer from the main process: one ping at a time, answered by the
 * renderer's main thread. Same log and alert as the loops of main and server (config/lagWatchdog.js).
 */
import { performance } from 'node:perf_hooks';
import { BEAT_MS, LAG_MS, createStallTracker } from '../config/lagWatchdog.js';

const NAME = 'renderer';
/** Lets main read the JS stack of a renderer that no longer answers */
const STACK_POLICY = { 'Document-Policy': ['include-js-call-stacks-in-crash-reports'] };

/** The app page only: pages of browser panes keep the headers of their site */
export function allowRendererStacks(ses, isAppPage) {
  ses.webRequest.onHeadersReceived(
    { urls: ['<all_urls>', 'file://*/*'], types: ['mainFrame'] },
    (details, callback) =>
      callback(
        isAppPage(details.webContentsId)
          ? { responseHeaders: { ...details.responseHeaders, ...STACK_POLICY } }
          : {}
      )
  );
}

export function watchRenderer({ webContents, dataDir }) {
  const tracker = createStallTracker({
    name: NAME,
    dataDir,
    sample: async () => {
      const stack = await webContents.mainFrame.collectJavaScriptCallStack();
      return stack
        ? stack
            .trim()
            .replace(/\s*\n\s*/g, ' < ')
            .replace(/\(\S*\//g, '(')
        : null;
    },
  });
  let askedAt = null;
  let checkedAt = performance.now();

  const ask = () => {
    const asked = performance.now();
    askedAt = asked;
    const done = () => {
      if (askedAt !== asked) return; // discarded meanwhile
      tracker.answered(performance.now() - asked);
      askedAt = null;
    };
    // a navigation rejects the ping: nothing to report
    webContents.executeJavaScript('0').then(done, done);
  };

  const timer = setInterval(() => {
    const now = performance.now();
    const heldUp = now - checkedAt > LAG_MS / 2; // main was busy or asleep, not the renderer
    checkedAt = now;
    if (webContents.isDestroyed() || webContents.isCrashed() || webContents.isLoadingMainFrame()) {
      tracker.discard();
      askedAt = null;
      return;
    }
    if (heldUp) {
      tracker.discard();
      askedAt = null;
    }
    if (askedAt === null) ask();
    else tracker.late(now - askedAt);
  }, BEAT_MS);
  webContents.once('destroyed', () => clearInterval(timer));
}
