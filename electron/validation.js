/**
 * Validation utilities for Electron IPC handlers
 * Extracted for testability
 */

/** What a clicked link may hand to the system; targets come from agent text */
const EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'vscode:']);

/**
 * Validate a URL before shell.openExternal: web pages (a local dev server included), mail and
 * VS Code. Files never go this way: `POST /api/files/open` checks them and reveals what could launch.
 */
export function isValidExternalUrl(urlString) {
  try {
    return EXTERNAL_PROTOCOLS.has(new URL(urlString).protocol);
  } catch (error) {
    // Invalid URL
    return false;
  }
}

/**
 * Route a window.open / target=_blank from the app or one of its frames (the Web-IDE) (#140):
 * http(s) goes back to the renderer, which picks built-in or system browser per the setting
 * (the system path still passes isValidExternalUrl); anything else is blocked as before.
 */
export function windowOpenRoute(urlString) {
  try {
    const { protocol } = new URL(urlString);
    return protocol === 'http:' || protocol === 'https:' ? 'renderer' : 'blocked';
  } catch {
    return 'blocked';
  }
}

/**
 * Cmd/Ctrl-click and middle click inside a frame (the Web-IDE): Chromium reports exactly those as
 * 'background-tab', and the renderer opens them where the link setting sends Cmd-click
 */
export const isOpenGesture = (disposition) => disposition === 'background-tab';

/**
 * Validate and sanitize dialog options
 */
export function validateDialogOptions(options, type) {
  if (!options || typeof options !== 'object') {
    return {};
  }

  const sanitized = {};

  if (type === 'messageBox') {
    // Validate message box options
    if (options.message && typeof options.message === 'string') {
      sanitized.message = options.message.slice(0, 1000); // Limit message length
    }
    if (options.title && typeof options.title === 'string') {
      sanitized.title = options.title.slice(0, 200);
    }
    if (options.detail && typeof options.detail === 'string') {
      sanitized.detail = options.detail.slice(0, 2000);
    }
    if (options.type && ['none', 'info', 'error', 'question', 'warning'].includes(options.type)) {
      sanitized.type = options.type;
    }
    if (Array.isArray(options.buttons)) {
      const validButtons = options.buttons
        .filter((b) => typeof b === 'string')
        .map((b) => b.slice(0, 50))
        .slice(0, 4);
      if (validButtons.length > 0) {
        sanitized.buttons = validButtons;
      }
    }
  } else if (type === 'openDialog') {
    // Validate open dialog options
    if (options.title && typeof options.title === 'string') {
      sanitized.title = options.title.slice(0, 200);
    }
    if (options.defaultPath && typeof options.defaultPath === 'string') {
      sanitized.defaultPath = options.defaultPath;
    }
    if (options.buttonLabel && typeof options.buttonLabel === 'string') {
      sanitized.buttonLabel = options.buttonLabel.slice(0, 50);
    }
    if (Array.isArray(options.properties)) {
      const validProps = [
        'openFile',
        'openDirectory',
        'multiSelections',
        'showHiddenFiles',
        'createDirectory',
        'promptToCreate',
        'noResolveAliases',
        'treatPackageAsDirectory',
      ];
      sanitized.properties = options.properties.filter((p) => validProps.includes(p));
    }
  }

  return sanitized;
}
