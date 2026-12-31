import { contextBridge, ipcRenderer } from 'electron';

/**
 * Preload script for secure IPC communication between renderer and main process
 * This script runs in a privileged context and exposes safe APIs to the renderer
 */

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
// The backend port is resolved by the main process (from SERVER_PORT / .env.local)
// and handed over as a launch argument. It must be readable synchronously because
// the renderer builds its API base URL at module-evaluation time.
const serverPortArg = process.argv.find((arg) => arg.startsWith('--devorbit-server-port='));
const serverPort = serverPortArg ? parseInt(serverPortArg.split('=')[1], 10) : null;

contextBridge.exposeInMainWorld('electronAPI', {
  // Port the backend server actually listens on
  serverPort: Number.isInteger(serverPort) ? serverPort : null,
  // Pairing link of another machine's server (ORKUMO_REMOTE) or null; sync for the same reason
  remoteLink: ipcRenderer.sendSync('remote-link'),

  // Platform information
  getPlatform: () => ipcRenderer.invoke('get-platform'),
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),

  // Updates (electron/updater.js): status pushes plus manual check / restart to update
  updates: {
    getStatus: () => ipcRenderer.invoke('update:get-status'),
    check: () => ipcRenderer.invoke('update:check'),
    install: () => ipcRenderer.invoke('update:install'),
    onStatus: (callback) => {
      if (typeof callback !== 'function') {
        throw new TypeError('Callback must be a function');
      }
      const handler = (event, status) => callback(status);
      ipcRenderer.on('update:status', handler);
      return () => ipcRenderer.removeListener('update:status', handler);
    },
  },
  // Menu "Settings…" (Cmd+,)
  onOpenSettings: (callback) => {
    if (typeof callback !== 'function') {
      throw new TypeError('Callback must be a function');
    }
    const handler = () => callback();
    ipcRenderer.on('open-settings', handler);
    return () => ipcRenderer.removeListener('open-settings', handler);
  },

  // External links
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  // window.open from the app or the Web-IDE, routed back for the link setting (#140)
  onOpenLink: (callback) => {
    if (typeof callback !== 'function') {
      throw new TypeError('Callback must be a function');
    }
    const handler = (event, url, gesture) => callback(url, gesture === true);
    ipcRenderer.on('open-link', handler);
    return () => ipcRenderer.removeListener('open-link', handler);
  },

  // Native dialogs
  showMessageBox: (options) => ipcRenderer.invoke('show-message-box', options),
  showOpenDialog: (options) => ipcRenderer.invoke('show-open-dialog', options),

  // BrowserView API for embedded browser preview with real Chrome DevTools
  browserView: {
    create: (viewId, bounds) => ipcRenderer.invoke('browser-view-create', { viewId, bounds }),
    navigate: (viewId, url) => ipcRenderer.invoke('browser-view-navigate', { viewId, url }),
    resize: (viewId, bounds) => ipcRenderer.invoke('browser-view-resize', { viewId, bounds }),
    destroy: (viewId) => ipcRenderer.invoke('browser-view-destroy', { viewId }),
    openDevTools: (viewId) => ipcRenderer.invoke('browser-view-open-devtools', { viewId }),
    closeDevTools: (viewId) => ipcRenderer.invoke('browser-view-close-devtools', { viewId }),
    refresh: (viewId) => ipcRenderer.invoke('browser-view-refresh', { viewId }),
    go: (viewId, direction) => ipcRenderer.invoke('browser-view-go', { viewId, direction }),
    onNavigate: (callback) => {
      if (typeof callback !== 'function') {
        throw new TypeError('Callback must be a function');
      }
      const handler = (event, state) => callback(state);
      ipcRenderer.on('browser-view-nav', handler);
      return () => ipcRenderer.removeListener('browser-view-nav', handler);
    },
    onFocus: (callback) => {
      if (typeof callback !== 'function') {
        throw new TypeError('Callback must be a function');
      }
      const handler = (event, viewId) => callback(viewId);
      ipcRenderer.on('browser-view-focus', handler);
      return () => ipcRenderer.removeListener('browser-view-focus', handler);
    },
    /** Chords the views hand to the renderer instead of the page: [{ id, key, meta, ctrl, alt, shift }] */
    setAppChords: (chords) => ipcRenderer.send('browser-view-app-chords', chords),
    onAppChord: (callback) => {
      if (typeof callback !== 'function') {
        throw new TypeError('Callback must be a function');
      }
      const handler = (event, id) => callback(id);
      ipcRenderer.on('app-shortcut', handler);
      return () => ipcRenderer.removeListener('app-shortcut', handler);
    },
  },

  // Environment
  isElectron: true,
  isDev: process.defaultApp || process.env.NODE_ENV === 'development',

  // Window state
  onFullscreenChange: (callback) => {
    if (typeof callback !== 'function') {
      throw new TypeError('Callback must be a function');
    }
    const handler = (event, isFullscreen) => callback(isFullscreen);
    ipcRenderer.on('fullscreen-change', handler);
    // Return cleanup function to remove the listener
    return () => ipcRenderer.removeListener('fullscreen-change', handler);
  },
  getFullscreenState: () => ipcRenderer.invoke('get-fullscreen-state'),
});

// Log successful preload
console.log('[Preload] Electron API exposed to renderer process');
