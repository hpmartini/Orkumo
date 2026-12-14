import { useEffect } from 'react';
import { runWorkspaceCommand } from '@hpmartini/agents-ui';
import {
  openInSystemBrowser,
  registerShellBrowser,
  routeLink,
  SHELL_BROWSER_KEY,
} from '@hpmartini/agents-ui/utils/links';

/** A link without its own pane: a new browser tab in the agents workspace, else the system browser */
export function openLinkAsBrowserTab(url: string) {
  if (!runWorkspaceCommand({ type: 'browser-tab', url })) openInSystemBrowser(url);
}

/** The page the retired side panel still had open (stored input: only http(s)) */
function parkedPage(): string | null {
  try {
    const url = localStorage.getItem(SHELL_BROWSER_KEY);
    return url && routeLink(url, 'builtin') === 'builtin' ? url : null;
  } catch {
    return null;
  }
}

function dropParkedPage() {
  try {
    localStorage.removeItem(SHELL_BROWSER_KEY);
  } catch {
    // storage unavailable: nothing was parked either
  }
}

// The agents view registers its workspace after its data loaded: wait that long, not forever
const PARKED_RETRY_MS = 500;
const PARKED_TRIES = 60;

/**
 * One built-in browser (I-06): links that used to land in the shell's side panel (app links,
 * Shift+click, Electron window.open) open as a browser tab of the agents workspace, which has
 * tabs, history across restarts and Cmd+W. A page the side panel had open becomes such a tab once.
 */
export function useLinkBrowserTabs() {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const parked = parkedPage();
    if (parked) {
      let tries = 0;
      const reopen = () => {
        if (runWorkspaceCommand({ type: 'browser-tab', url: parked })) dropParkedPage();
        else if (++tries < PARKED_TRIES) timer = setTimeout(reopen, PARKED_RETRY_MS);
      };
      reopen();
    } else dropParkedPage();
    const unregister = registerShellBrowser(openLinkAsBrowserTab);
    return () => {
      clearTimeout(timer);
      unregister();
    };
  }, []);
}
