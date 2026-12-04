import {
  app,
  BrowserWindow,
  BrowserView,
  ipcMain,
  Menu,
  dialog,
  shell,
  session,
  globalShortcut,
  screen,
  net as electronNet,
} from 'electron';
import { fileURLToPath } from 'url';
import path from 'path';
import { fork } from 'child_process';
import * as fs from 'fs';
import { createServer } from 'net';
import { serverExecArgv, serverForkEnv, sendSecretWhenReady } from './serverFork.js';
import dotenv from 'dotenv';
import { isValidExternalUrl, validateDialogOptions, windowOpenRoute } from './validation.js';
import { APP_NAME, LEGACY_USER_DATA_DIR } from './constants.js';
import { wireBrowserViewNav, goHistory, wireViewPopups } from './browserViewNav.js';
import { persistSessionCookies } from './cookiePersistence.js';
import { createChatSync } from './chatSync.js';
import { findChatView, typeScript } from './chatPrompt.js';
import { PORTS } from '../config/defaults.js';
import electronUpdater from 'electron-updater';
import {
  setupUpdater,
  resolveUpdateMode,
  hasUpdateConfigFile,
  isDeveloperIdSigned,
  appBundlePath,
  canSwapBundle,
  readAutoUpdateSetting,
} from './updater.js';
import { buildMenuTemplate } from './menu.js';
import { channelOf } from './selfUpdate.js';
import { createRendererSecret, markRendererRequests } from './rendererSecret.js';

// Before anything reads userData (single-instance lock, sessions, data dir)
app.setPath('userData', path.join(app.getPath('appData'), LEGACY_USER_DATA_DIR));

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load .env.local before any port is resolved. The path must be absolute:
// when launched from Finder the cwd is `/`, not the project root, so the
// cwd-relative lookup the server uses would silently find nothing here.
dotenv.config({ path: path.join(__dirname, '..', '.env.local') });

// Server process reference
let serverProcess = null;
let mainWindow = null;
let isShuttingDown = false;

// BrowserView instances for embedded browser previews
// Map of viewId -> { view: BrowserView, devToolsWindow: BrowserWindow | null, popups: Set<BrowserWindow> }
const browserViews = new Map();
const BROWSER_PREVIEW_PARTITION = 'persist:browser-preview';
// Per launch: marks the main and quick window's requests to our server (electron/rendererSecret.js)
const RENDERER_SECRET = createRendererSecret();
const isOwnWindow = (win, webContentsId) =>
  !!win && !win.isDestroyed() && win.webContents.id === webContentsId;

function destroyBrowserView(viewId) {
  const entry = browserViews.get(viewId);
  if (!entry) return;
  browserViews.delete(viewId);
  if (entry.devToolsWindow && !entry.devToolsWindow.isDestroyed()) entry.devToolsWindow.close();
  entry.popups.forEach((popup) => !popup.isDestroyed() && popup.close());
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.removeBrowserView(entry.view);
  // removeBrowserView only detaches; without close() the page keeps running (and playing audio)
  if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close();
  console.log(`[BrowserView] Destroyed view ${viewId}`);
}

const isDev = !app.isPackaged;
const VITE_PORT = parseInt(process.env.VITE_PORT || String(PORTS.devhub), 10);
const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL || `http://localhost:${VITE_PORT}`;
const SERVER_PORT = parseInt(process.env.SERVER_PORT || String(PORTS.server), 10);

// DevHub-pro#8: with ORKUMO_REMOTE (also from .env.local) set to another machine's pairing link
// (devorbit://pair?url=…&token=…, Settings → Remote there) the app starts no server of its own and
// talks to that one. Not a launch argument: the token would show up in the process list.
const REMOTE_LINK = (process.env.ORKUMO_REMOTE ?? '').startsWith('devorbit://pair?')
  ? process.env.ORKUMO_REMOTE
  : null;
ipcMain.on('remote-link', (event) => {
  event.returnValue = REMOTE_LINK;
});

// Quick window (#251): a small prompt field over everything, toggled by a system-wide shortcut.
// ORKUMO_QUICK_SHORTCUT (Electron accelerator, also from .env.local) overrides it, empty turns it off.
const QUICK_SHORTCUT = process.env.ORKUMO_QUICK_SHORTCUT ?? 'Alt+Shift+Space';
let quickWindow = null;
// Only these two sizes: the prompt field, and the field with the streamed answer below it
const QUICK_SMALL = { width: 680, height: 64 };
const QUICK_LARGE = { width: 680, height: 520 };
let quickExpanded = false;

function setQuickExpanded(expanded) {
  quickExpanded = expanded === true;
  if (!quickWindow || quickWindow.isDestroyed()) return;
  const { width, height } = quickExpanded ? QUICK_LARGE : QUICK_SMALL;
  // resizable: false also blocks setSize on some platforms
  quickWindow.setResizable(true);
  quickWindow.setSize(width, height);
  quickWindow.setResizable(false);
}

function toggleQuickWindow() {
  if (quickWindow?.isVisible()) return quickWindow.hide();
  if (!quickWindow || quickWindow.isDestroyed()) {
    quickWindow = new BrowserWindow({
      ...QUICK_SMALL,
      frame: false,
      resizable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      show: false,
      backgroundColor: '#0f172a',
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: false,
        preload: path.join(__dirname, 'preload.js'),
        additionalArguments: [`--devorbit-server-port=${SERVER_PORT}`],
      },
    });
    // The renderer uses the HashRouter in Electron
    if (isDev) quickWindow.loadURL(`${VITE_DEV_SERVER_URL}#/quick`);
    else quickWindow.loadFile(path.join(__dirname, '../dist/index.html'), { hash: '/quick' });
    // Spotlight-like: clicking elsewhere hides it, unless it shows a chat
    quickWindow.on('blur', () => !quickExpanded && quickWindow?.hide());
    // Every way of hiding (Escape, shortcut, blur) ends the renderer's chat unless it was handed over
    quickWindow.on('hide', () => quickWindow?.webContents.send('quick-hidden'));
    quickWindow.on('closed', () => (quickWindow = null));
    // Model answers render links: same guard as the main window, and no navigating away from the app
    quickWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (windowOpenRoute(url) === 'renderer') mainWindow?.webContents.send('open-link', url);
      else console.warn('[Electron] Blocked attempt to open invalid URL:', url);
      return { action: 'deny' };
    });
    quickWindow.webContents.on('will-navigate', (event, url) => {
      if (url !== quickWindow?.webContents.getURL()) event.preventDefault();
    });
  }
  // Opens small and empty every time; the renderer ended its chat when it was hidden
  setQuickExpanded(false);
  // On the display the pointer is on, in the upper third like Spotlight
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  quickWindow.setPosition(
    Math.round(workArea.x + (workArea.width - 680) / 2),
    Math.round(workArea.y + workArea.height * 0.25)
  );
  quickWindow.show();
  quickWindow.focus();
}

/** Brings the main window up and sends it `channel` with `payload` once it listens */
function sendToMainWindow(channel, payload) {
  // Main window closed (macOS keeps the app running): open it again, hand over once it has loaded
  if (!mainWindow) {
    createWindow();
    mainWindow.webContents.once('did-finish-load', () =>
      // the renderer subscribes in an effect after the first paint
      setTimeout(() => mainWindow?.webContents.send(channel, payload), 1500)
    );
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  mainWindow.webContents.send(channel, payload);
}

function setupQuickWindow() {
  // Also reachable without the shortcut (tests, a future menu entry)
  app.on('orkumo-quick-toggle', toggleQuickWindow);
  ipcMain.on('quick-hide', () => quickWindow?.hide());
  ipcMain.on('quick-expand', (_event, expanded) => setQuickExpanded(expanded));
  ipcMain.on('quick-submit', (_event, text) => {
    quickWindow?.hide();
    if (typeof text !== 'string' || !text.trim()) return;
    sendToMainWindow('quick-prompt', text.slice(0, 20000));
  });
  // The quick window's running chat moves to the Agents view instead of a new one starting
  ipcMain.on('quick-open-chat', (_event, chatId) => {
    quickWindow?.hide();
    if (typeof chatId !== 'string' || !chatId || chatId.length > 200) return;
    sendToMainWindow('quick-chat', chatId);
  });
  if (!QUICK_SHORTCUT) return;
  try {
    if (!globalShortcut.register(QUICK_SHORTCUT, toggleQuickWindow))
      console.warn(`[Electron] Quick window shortcut ${QUICK_SHORTCUT} is taken by another app`);
  } catch (err) {
    console.warn(`[Electron] Quick window shortcut ${QUICK_SHORTCUT} is invalid:`, err.message);
  }
}

/**
 * Create the main application window
 */
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 768,
    backgroundColor: '#0f172a',
    title: APP_NAME,
    // Custom titlebar like Notion/VS Code - tabs are rendered in the titlebar area
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 12, y: 12 }, // Position macOS traffic lights
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false, // Required for some native modules
      preload: path.join(__dirname, 'preload.js'),
      // Hand the resolved backend port to the preload script. The renderer needs
      // it synchronously, so it travels as a launch argument rather than IPC.
      additionalArguments: [`--devorbit-server-port=${SERVER_PORT}`],
    },
    show: false, // Don't show until ready
  });

  // Show window when ready to avoid flashing
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  // Surface renderer load failures in the main-process log. Without this a
  // failed loadURL leaves a blank window and no trace of why.
  mainWindow.webContents.on(
    'did-fail-load',
    (_event, errorCode, errorDescription, validatedURL) => {
      // -3 is ERR_ABORTED, which a normal Vite full-reload triggers.
      if (errorCode === -3) return;
      console.error(
        `[Electron] Failed to load ${validatedURL}: ${errorDescription} (${errorCode})`
      );
    }
  );
  // A reload (Cmd+R, ErrorBoundary) skips React cleanup: native views would stay on top
  // of the new page with no pane left to close them. SPA route changes are same-document.
  mainWindow.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) [...browserViews.keys()].forEach(destroyBrowserView);
  });
  mainWindow.webContents.on('did-finish-load', () => {
    console.log('[Electron] Renderer finished loading', mainWindow.webContents.getURL());
  });

  // Load the app
  if (isDev) {
    mainWindow.loadURL(VITE_DEV_SERVER_URL);
    // Open DevTools in development
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  // Handle external links with URL validation
  // Links from the app and its frames (Web-IDE) open per the link setting in the renderer (#140)
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (windowOpenRoute(url) === 'renderer') {
      mainWindow.webContents.send('open-link', url);
    } else {
      console.warn('[Electron] Blocked attempt to open invalid URL:', url);
    }
    return { action: 'deny' };
  });

  // Handle window close
  mainWindow.on('closed', () => {
    // a hidden quick window must not keep the app (or the dock's activate) from seeing no window
    quickWindow?.destroy();
    mainWindow = null;
  });

  // Track fullscreen state and notify renderer
  mainWindow.on('enter-full-screen', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('fullscreen-change', true);
    }
  });

  mainWindow.on('leave-full-screen', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('fullscreen-change', false);
    }
  });

  // Create application menu
  createApplicationMenu();
}

/**
 * Create application menu (electron/menu.js)
 */
function createApplicationMenu() {
  const template = buildMenuTemplate({
    appName: APP_NAME,
    isMac: process.platform === 'darwin',
    onRefresh: () => mainWindow?.reload(),
    onCheckForUpdates: checkForUpdatesFromMenu,
    onOpenSettings: () => sendToMainWindow('open-settings'),
    openExternal: (url) => shell.openExternal(url),
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/**
 * Check if a port is available
 */
async function isPortAvailable(port) {
  return new Promise((resolve) => {
    const server = createServer();
    let resolved = false;

    // Set a timeout to prevent hanging indefinitely
    const timeout = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        console.warn(`[Electron] Port check timeout for port ${port}`);
        server.close();
        resolve(false);
      }
    }, 5000);

    server.once('error', (err) => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timeout);
        if (err.code === 'EADDRINUSE') {
          console.log(`[Electron] Port ${port} is already in use`);
        } else {
          console.warn(`[Electron] Port check error for port ${port}:`, err.code, err.message);
        }
        resolve(false);
      }
    });

    server.once('listening', () => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timeout);
        server.close();
        resolve(true);
      }
    });

    // Bind the wildcard address, exactly as the backend's `server.listen(PORT)`
    // does. Probing only 127.0.0.1 succeeds while another process holds the
    // wildcard socket, so the real listen then fails with EADDRINUSE.
    server.listen(port);
  });
}

/**
 * Check if the backend server is ready by polling health endpoint
 */
async function waitForServerReady(maxAttempts = 60, delayMs = 500) {
  const serverUrl = `http://localhost:${SERVER_PORT}`;

  console.log(`[Electron] Waiting for server to be ready at ${serverUrl}/api/health...`);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    // The server process dying is terminal - polling on would only keep hitting
    // whatever other process happens to own the port.
    if (serverProcess && serverProcess.exitCode !== null) {
      throw new Error(
        `Backend server exited with code ${serverProcess.exitCode} before it became ready.`
      );
    }

    try {
      const response = await fetch(`${serverUrl}/api/health`);
      if (response && response.ok) {
        const data = await response.json().catch(() => ({}));
        console.log(`[Electron] Backend server ready after ${attempt * delayMs}ms`, data);
        return true;
      } else {
        console.log(
          `[Electron] Health check attempt ${attempt}/${maxAttempts}: status=${response?.status}`
        );
      }
    } catch (error) {
      // Server not ready yet, continue polling
      if (attempt % 10 === 0) {
        console.log(`[Electron] Health check attempt ${attempt}/${maxAttempts}: ${error.message}`);
      }
    }

    // Wait before next attempt
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }

  throw new Error(`Server failed to become ready after ${maxAttempts * delayMs}ms`);
}

/**
 * Start the backend server
 */
async function startBackendServer() {
  console.log('[Electron] Starting backend server...');
  console.log('[Electron] isDev:', isDev);
  console.log('[Electron] resourcesPath:', process.resourcesPath);

  // Check if port is available
  const portAvailable = await isPortAvailable(SERVER_PORT);
  if (!portAvailable) {
    throw new Error(
      `Port ${SERVER_PORT} is already in use. Please close the application using this port and try again.\n\n` +
        `Common solutions:\n` +
        `- Check if another instance of ${APP_NAME} is running\n` +
        `- Check for other applications using port ${SERVER_PORT}\n` +
        `- Kill the process: lsof -ti:${SERVER_PORT} | xargs kill -9 (macOS/Linux)`
    );
  }

  const serverPath = isDev
    ? path.join(__dirname, '../server/index.js')
    : path.join(process.resourcesPath, 'app.asar.unpacked', 'dist-server/index.js');

  console.log('[Electron] Server path:', serverPath);

  // Check if server file exists
  if (!fs.existsSync(serverPath)) {
    throw new Error(`Server file not found at: ${serverPath}`);
  }

  // In production, we need to set up proper module resolution
  // The bundled server runs from app.asar.unpacked/dist-server
  const serverCwd = isDev
    ? path.join(__dirname, '..')
    : path.join(process.resourcesPath, 'app.asar.unpacked', 'dist-server');

  // Add the asar path to NODE_PATH so the server can find its dependencies
  const asarNodeModules = isDev ? '' : path.join(process.resourcesPath, 'app.asar', 'node_modules');

  // Also add unpacked node_modules for native modules like node-pty
  const unpackedNodeModules = isDev
    ? ''
    : path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules');

  const nodePaths = [asarNodeModules, unpackedNodeModules, process.env.NODE_PATH || '']
    .filter(Boolean)
    .join(path.delimiter);

  console.log('[Electron] Server CWD:', serverCwd);
  console.log('[Electron] NODE_PATH:', nodePaths);

  // Build enhanced PATH that includes common Node.js installation paths
  // Electron apps don't inherit the user's shell PATH, so we need to add these manually
  // Use multiple fallbacks for HOME since Electron might not have it set
  const homeDir =
    process.env.HOME || process.env.USERPROFILE || `/Users/${process.env.USER}` || '/Users';
  const nvmDir = process.env.NVM_DIR || `${homeDir}/.nvm`;

  console.log('[Electron] HOME:', homeDir);
  console.log('[Electron] NVM_DIR:', nvmDir);

  // Scan for NVM node versions
  const nvmNodePaths = [];
  try {
    const nvmVersionsPath = `${nvmDir}/versions/node`;
    console.log('[Electron] Checking NVM path:', nvmVersionsPath);
    if (fs.existsSync(nvmVersionsPath)) {
      const versions = fs.readdirSync(nvmVersionsPath);
      console.log('[Electron] Found NVM versions:', versions);
      versions
        .sort()
        .reverse()
        .forEach((v) => {
          const binPath = `${nvmVersionsPath}/${v}/bin`;
          if (fs.existsSync(binPath)) {
            nvmNodePaths.push(binPath);
          }
        });
    } else {
      console.log('[Electron] NVM versions path does not exist');
    }
  } catch (err) {
    console.error('[Electron] Error scanning NVM versions:', err);
  }

  // NVM paths MUST come first to override any Homebrew node installation
  // This ensures NVM's node is used while other homebrew binaries (like code-server) remain accessible
  const additionalPaths = [
    ...nvmNodePaths, // NVM versioned paths first (e.g., ~/.nvm/versions/node/v20.x.x/bin)
    `${nvmDir}/current/bin`, // NVM current symlink
    `${homeDir}/.volta/bin`,
    `${homeDir}/.asdf/shims`,
    `${homeDir}/.bun/bin`,
    `${homeDir}/Library/pnpm`,
    '/opt/homebrew/bin', // gh, tailscale: Finder/Dock launch inherits only /usr/bin:/bin:/usr/sbin:/sbin
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ].filter((p) => p && fs.existsSync(p));

  // Filter out problematic paths from inherited PATH
  // Only exclude node-specific paths - keep /opt/homebrew/bin for other binaries like code-server
  const filteredInheritedPath = (process.env.PATH || '')
    .split(':')
    .filter((p) => {
      if (!p) return false;
      // Exclude Homebrew's node-specific paths (NVM paths come first anyway)
      if (p.includes('homebrew/Cellar/node')) return false;
      if (p.includes('homebrew/opt/node')) return false;
      return true;
    })
    .join(':');

  const enhancedPath = [...additionalPaths, filteredInheritedPath].filter(Boolean).join(':');

  console.log('[Electron] Enhanced PATH (first 5):', enhancedPath.split(':').slice(0, 5).join(':'));
  console.log('[Electron] NVM paths found:', nvmNodePaths.length);

  // Get the user data path for persistent storage
  // This path persists across app updates (outside the app bundle)
  const userDataPath = app.getPath('userData');
  const dataPath = path.join(userDataPath, 'data');

  console.log('[Electron] User data path:', userDataPath);
  console.log('[Electron] Data storage path:', dataPath);

  // Ensure data directory exists
  if (!fs.existsSync(dataPath)) {
    fs.mkdirSync(dataPath, { recursive: true });
  }

  // Migrate data from old location (inside app bundle) to new persistent location
  // This is needed for users upgrading from versions that stored data inside the app
  if (!isDev) {
    const oldDataPath = path.join(process.resourcesPath, 'data');
    const migrationMarker = path.join(dataPath, '.migrated');

    if (!fs.existsSync(migrationMarker) && fs.existsSync(oldDataPath)) {
      console.log('[Electron] Migrating data from old location:', oldDataPath);
      const filesToMigrate = ['config.json', 'settings.json', 'custom-ides.json'];

      for (const file of filesToMigrate) {
        const oldFile = path.join(oldDataPath, file);
        const newFile = path.join(dataPath, file);

        if (fs.existsSync(oldFile) && !fs.existsSync(newFile)) {
          try {
            const content = fs.readFileSync(oldFile, 'utf-8');
            fs.writeFileSync(newFile, content);
            console.log(`[Electron] Migrated ${file}`);
          } catch (err) {
            console.error(`[Electron] Failed to migrate ${file}:`, err);
          }
        }
      }

      // Create migration marker
      fs.writeFileSync(
        migrationMarker,
        JSON.stringify(
          {
            migratedAt: new Date().toISOString(),
            oldPath: oldDataPath,
            newPath: dataPath,
          },
          null,
          2
        )
      );
      console.log('[Electron] Data migration complete');
    }
  }

  // Set environment variables for server
  const env = {
    ...process.env,
    PATH: enhancedPath,
    SERVER_PORT: String(SERVER_PORT),
    NODE_ENV: isDev ? 'development' : 'production',
    ELECTRON_MODE: 'true',
    NODE_PATH: nodePaths,
    DEVORBIT_DATA_PATH: dataPath, // Pass userData path to server for persistent storage
  };

  // Store server output for debugging
  let serverOutput = '';

  serverProcess = fork(serverPath, [], {
    env: serverForkEnv(env),
    // no inspector for the server: it holds the secret (see serverFork.js)
    execArgv: serverExecArgv(process.execArgv),
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    cwd: serverCwd,
  });
  // The secret goes over the IPC channel, not the env (any process of the same user reads the env),
  // and only once the server has installed its listener
  sendSecretWhenReady(serverProcess, RENDERER_SECRET);

  // Capture stdout
  serverProcess.stdout?.on('data', (data) => {
    const output = data.toString();
    serverOutput += output;
    console.log('[Server]', output.trim());
  });

  // Capture stderr
  serverProcess.stderr?.on('data', (data) => {
    const output = data.toString();
    serverOutput += output;
    console.error('[Server Error]', output.trim());
  });

  serverProcess.on('error', (error) => {
    console.error('[Electron] Server process error:', error);
    console.error('[Electron] Server output so far:', serverOutput);
    throw error;
  });

  serverProcess.on('exit', (code, signal) => {
    console.log(`[Electron] Server process exited with code ${code}, signal ${signal}`);
    if (serverOutput) {
      console.log('[Electron] Server output:', serverOutput.slice(-2000));
    }

    // If server crashes after startup (code !== 0) and window exists, show error
    // Don't show error if we're in the process of shutting down
    if (code !== 0 && code !== null && !isShuttingDown && mainWindow && !mainWindow.isDestroyed()) {
      console.error(`[Electron] Server crashed with exit code ${code}`);
      dialog.showMessageBox(mainWindow, {
        type: 'error',
        title: 'Backend Server Crashed',
        message: 'The backend server has unexpectedly crashed.',
        detail:
          `Exit code: ${code}\n\n` +
          `Server output:\n${serverOutput.slice(-1000)}\n\n` +
          `The application may not function correctly. Please restart the application.`,
        buttons: ['OK'],
      });
    }
  });

  // Wait for server to be ready by polling health endpoint
  await waitForServerReady();
  console.log('[Electron] Backend server started on port', SERVER_PORT);
}

/**
 * Stop the backend server
 */
function stopBackendServer() {
  if (!serverProcess || isShuttingDown) {
    return; // Early return if already shutting down or no process
  }

  isShuttingDown = true;
  console.log('[Electron] Stopping backend server...');

  // Capture the process reference and clear it immediately to prevent multiple calls
  const processToKill = serverProcess;
  serverProcess = null;

  processToKill.kill('SIGTERM');

  // Set a timeout to forcefully kill the process if it doesn't exit within 5 seconds
  const killTimer = setTimeout(() => {
    if (processToKill && processToKill.exitCode === null) {
      console.warn('[Electron] Server did not exit gracefully, sending SIGKILL...');
      processToKill.kill('SIGKILL');
    }
  }, 5000);

  // Clear timeout if process exits before 5 seconds to prevent unnecessary SIGKILL
  processToKill.once('exit', () => clearTimeout(killTimer));
}

/**
 * IPC Handlers
 */
function setupIpcHandlers() {
  // Handle opening external links with URL validation
  ipcMain.handle('open-external', async (event, url) => {
    if (!url || typeof url !== 'string') {
      return { success: false, error: 'Invalid URL provided' };
    }

    if (!isValidExternalUrl(url, isDev)) {
      console.warn('[Electron] Blocked attempt to open invalid URL:', url);
      return {
        success: false,
        error: 'URL validation failed: Only http:// and https:// URLs are allowed',
      };
    }

    try {
      await shell.openExternal(url);
      return { success: true };
    } catch (error) {
      console.error('[Electron] Failed to open external URL:', error);
      return { success: false, error: error.message };
    }
  });

  // Handle showing native dialogs with input validation
  ipcMain.handle('show-message-box', async (event, options) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return { success: false, error: 'Main window not available' };
    }

    try {
      const sanitizedOptions = validateDialogOptions(options, 'messageBox');
      const result = await dialog.showMessageBox(mainWindow, sanitizedOptions);
      return { success: true, ...result };
    } catch (error) {
      console.error('[Electron] Dialog error:', error);
      return { success: false, error: error.message };
    }
  });

  // Handle opening directory picker with input validation
  ipcMain.handle('show-open-dialog', async (event, options) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return { success: false, error: 'Main window not available' };
    }

    try {
      const sanitizedOptions = validateDialogOptions(options, 'openDialog');
      const result = await dialog.showOpenDialog(mainWindow, sanitizedOptions);
      return { success: true, ...result };
    } catch (error) {
      console.error('[Electron] Dialog error:', error);
      return { success: false, error: error.message };
    }
  });

  // Get app version
  ipcMain.handle('get-app-version', () => {
    return app.getVersion();
  });

  // Get fullscreen state
  ipcMain.handle('get-fullscreen-state', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return false;
    }
    return mainWindow.isFullScreen();
  });

  // Get platform info
  ipcMain.handle('get-platform', () => {
    return {
      platform: process.platform,
      arch: process.arch,
      version: process.version,
    };
  });

  // ============================================
  // BrowserView IPC Handlers for embedded browser preview
  // ============================================

  // Create a new BrowserView
  ipcMain.handle('browser-view-create', async (event, { viewId, bounds }) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return { success: false, error: 'Main window not available' };
    }

    if (browserViews.has(viewId)) {
      return { success: false, error: 'View already exists' };
    }

    try {
      const view = new BrowserView({
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          partition: BROWSER_PREVIEW_PARTITION,
        },
      });
      // External sites load here too: grant camera/mic/location etc. only to local dev apps
      view.webContents.session.setPermissionRequestHandler(
        (_wc, _permission, callback, details) => {
          try {
            const host = new URL(details.requestingUrl).hostname;
            callback(['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(host));
          } catch {
            callback(false);
          }
        }
      );

      // target=_blank stays in the view; sign-in popups become sandboxed child windows
      const popups = wireViewPopups(view.webContents, {
        parent: mainWindow,
        partition: BROWSER_PREVIEW_PARTITION,
        route: windowOpenRoute,
      });

      wireBrowserViewNav(view.webContents, (state) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('browser-view-nav', { viewId, ...state });
        }
      });

      // Set bounds
      view.setBounds({
        x: Math.round(bounds.x),
        y: Math.round(bounds.y),
        width: Math.round(bounds.width),
        height: Math.round(bounds.height),
      });

      // Enable auto-resize to match parent window
      view.setAutoResize({ width: false, height: false, horizontal: false, vertical: false });

      // Add to main window
      mainWindow.addBrowserView(view);

      // Store reference
      browserViews.set(viewId, { view, devToolsWindow: null, popups });

      console.log(`[BrowserView] Created view ${viewId} with bounds:`, bounds);
      return { success: true };
    } catch (error) {
      console.error(`[BrowserView] Failed to create view ${viewId}:`, error);
      return { success: false, error: error.message };
    }
  });

  // Navigate BrowserView to URL
  ipcMain.handle('browser-view-navigate', async (event, { viewId, url }) => {
    const entry = browserViews.get(viewId);
    if (!entry) {
      return { success: false, error: 'View not found' };
    }

    try {
      // Any http/https host is fine: the view is sandboxed, without Node or preload
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        return { success: false, error: 'Only http and https protocols are allowed' };
      }

      await entry.view.webContents.loadURL(url);
      console.log(`[BrowserView] Navigated view ${viewId} to ${url}`);
      return { success: true };
    } catch (error) {
      console.error(`[BrowserView] Failed to navigate view ${viewId}:`, error);
      return { success: false, error: error.message };
    }
  });

  // Resize/reposition BrowserView
  ipcMain.handle('browser-view-resize', async (event, { viewId, bounds }) => {
    const entry = browserViews.get(viewId);
    if (!entry) {
      return { success: false, error: 'View not found' };
    }

    try {
      entry.view.setBounds({
        x: Math.round(bounds.x),
        y: Math.round(bounds.y),
        width: Math.round(bounds.width),
        height: Math.round(bounds.height),
      });
      return { success: true };
    } catch (error) {
      console.error(`[BrowserView] Failed to resize view ${viewId}:`, error);
      return { success: false, error: error.message };
    }
  });

  // Destroy BrowserView
  ipcMain.handle('browser-view-destroy', async (event, { viewId }) => {
    const entry = browserViews.get(viewId);
    if (!entry) {
      return { success: false, error: 'View not found' };
    }

    try {
      destroyBrowserView(viewId);
      return { success: true };
    } catch (error) {
      console.error(`[BrowserView] Failed to destroy view ${viewId}:`, error);
      return { success: false, error: error.message };
    }
  });

  // Open DevTools for BrowserView
  ipcMain.handle('browser-view-open-devtools', async (event, { viewId }) => {
    const entry = browserViews.get(viewId);
    if (!entry) {
      return { success: false, error: 'View not found' };
    }

    try {
      // If DevTools window already exists and is open, focus it
      if (entry.devToolsWindow && !entry.devToolsWindow.isDestroyed()) {
        entry.devToolsWindow.focus();
        return { success: true };
      }

      // Create a new window for DevTools
      const devToolsWindow = new BrowserWindow({
        width: 800,
        height: 600,
        title: 'DevTools - Browser Preview',
        autoHideMenuBar: true,
      });

      // Open DevTools in the new window
      entry.view.webContents.setDevToolsWebContents(devToolsWindow.webContents);
      entry.view.webContents.openDevTools({ mode: 'detach' });

      // Store reference
      entry.devToolsWindow = devToolsWindow;

      // Clean up when DevTools window is closed
      devToolsWindow.on('closed', () => {
        if (browserViews.has(viewId)) {
          browserViews.get(viewId).devToolsWindow = null;
        }
      });

      console.log(`[BrowserView] Opened DevTools for view ${viewId}`);
      return { success: true };
    } catch (error) {
      console.error(`[BrowserView] Failed to open DevTools for view ${viewId}:`, error);
      return { success: false, error: error.message };
    }
  });

  // Close DevTools for BrowserView
  ipcMain.handle('browser-view-close-devtools', async (event, { viewId }) => {
    const entry = browserViews.get(viewId);
    if (!entry) {
      return { success: false, error: 'View not found' };
    }

    try {
      if (entry.devToolsWindow && !entry.devToolsWindow.isDestroyed()) {
        entry.devToolsWindow.close();
        entry.devToolsWindow = null;
      }
      entry.view.webContents.closeDevTools();
      console.log(`[BrowserView] Closed DevTools for view ${viewId}`);
      return { success: true };
    } catch (error) {
      console.error(`[BrowserView] Failed to close DevTools for view ${viewId}:`, error);
      return { success: false, error: error.message };
    }
  });

  // Back/forward in the BrowserView's history (#182)
  ipcMain.handle('browser-view-go', async (event, { viewId, direction }) => {
    const entry = browserViews.get(viewId);
    if (!entry) {
      return { success: false, error: 'View not found' };
    }
    try {
      goHistory(entry.view.webContents, direction);
      return { success: true };
    } catch (error) {
      console.error(`[BrowserView] Failed to go ${direction} in view ${viewId}:`, error);
      return { success: false, error: error.message };
    }
  });

  // Refresh BrowserView
  ipcMain.handle('browser-view-refresh', async (event, { viewId }) => {
    const entry = browserViews.get(viewId);
    if (!entry) {
      return { success: false, error: 'View not found' };
    }

    try {
      entry.view.webContents.reload();
      console.log(`[BrowserView] Refreshed view ${viewId}`);
      return { success: true };
    } catch (error) {
      console.error(`[BrowserView] Failed to refresh view ${viewId}:`, error);
      return { success: false, error: error.message };
    }
  });

  // Chats mode (#280): the user's claude.ai / ChatGPT conversations through the built-in
  // browser's login; its cookies stay in this process, the server gets conversations only
  let chatSync = null;
  ipcMain.handle('chat-sync', async () => {
    if (REMOTE_LINK) {
      const unavailable = {
        status: 'unavailable',
        added: 0,
        updated: 0,
        reason: 'Sync runs on the machine of the Orkumo server; import an export there',
      };
      return { claude: unavailable, chatgpt: unavailable };
    }
    return getChatSync().sync();
  });

  // Images of the chat view, fetched with the built-in browser's login (main process only)
  ipcMain.handle('chat-asset', async (_event, { provider, ref }) => {
    if (REMOTE_LINK) return null;
    try {
      return await getChatSync().asset(provider, ref);
    } catch {
      return null;
    }
  });

  // "Continue writing": types into the provider's page of that conversation (chatPrompt.js)
  ipcMain.handle('chat-type-prompt', async (_event, { provider, id, text, submit }) => {
    if (typeof text !== 'string' || !text.trim() || text.length > 100_000) return 'no-field';
    const webContents = findChatView(
      [...browserViews.values()].map(({ view }) => ({
        url: view.webContents.getURL(),
        target: view.webContents,
      })),
      provider,
      id
    );
    if (!webContents) return 'no-page';
    if (webContents.isLoading()) return 'loading';
    try {
      return await webContents.executeJavaScript(typeScript(text, submit !== false), true);
    } catch {
      return 'no-field';
    }
  });

  function getChatSync() {
    return (chatSync ??= createChatSync({
      providerFetch: (url, init) =>
        session.fromPartition(BROWSER_PREVIEW_PARTITION).fetch(url, init),
      serverUrl: `http://127.0.0.1:${SERVER_PORT}`,
      onProgress: (provider, progress) => {
        if (mainWindow && !mainWindow.isDestroyed())
          mainWindow.webContents.send('chat-sync-progress', { provider, ...progress });
      },
    }));
  }

  // Check if running in Electron
  ipcMain.handle('is-electron', () => {
    return true;
  });
}

// Created on first use: resolving the mode runs codesign, which should not delay the first window
let updater = null;
function getUpdater() {
  if (updater) return updater;
  const bundlePath = appBundlePath(process.execPath);
  const mode = resolveUpdateMode({
    isDev,
    platform: process.platform,
    env: process.env,
    hasUpdateConfig: !isDev && hasUpdateConfigFile(process.resourcesPath),
    macSigned: () => isDeveloperIdSigned(bundlePath),
    canSwap: () => canSwapBundle(bundlePath),
  });
  const dataPath = path.join(app.getPath('userData'), 'data');
  updater = setupUpdater({
    mode,
    autoUpdater: electronUpdater.autoUpdater,
    currentVersion: app.getVersion(),
    fetch: (url, init) => electronNet.fetch(url, init), // system proxy and certificate store
    updatesDir: path.join(app.getPath('userData'), 'updates'),
    bundlePath,
    isAutoEnabled: () => readAutoUpdateSetting(dataPath),
    onStatus: (status) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update:status', status);
      }
    },
    quit: () => app.quit(),
  });
  return updater;
}

/** Menu "Check for Updates…": the main window's banner shows the outcome */
function checkForUpdatesFromMenu() {
  sendToMainWindow('update:status', getUpdater().getStatus());
  getUpdater().check({ manual: true });
}

function setupUpdateIpc() {
  // before the first automatic check the status is only a placeholder; no codesign for it
  ipcMain.handle('update:get-status', () => {
    if (updater) return updater.getStatus();
    const currentVersion = app.getVersion();
    const channel = channelOf(currentVersion);
    return { state: 'idle', mode: null, currentVersion, channel, lastCheck: null, manual: false };
  });
  ipcMain.handle('update:check', () => getUpdater().check({ manual: true }));
  ipcMain.handle('update:install', () => getUpdater().install());
}

/**
 * App lifecycle
 */

// This method will be called when Electron has finished initialization
app.whenReady().then(async () => {
  persistSessionCookies(session.fromPartition(BROWSER_PREVIEW_PARTITION));
  try {
    // Start backend server first; a remote client has none
    if (!REMOTE_LINK) {
      await startBackendServer();
      markRendererRequests(session.defaultSession, {
        secret: RENDERER_SECRET,
        port: SERVER_PORT,
        isTrustedContents: (id) => isOwnWindow(mainWindow, id) || isOwnWindow(quickWindow, id),
      });
    }

    // Setup IPC handlers
    setupIpcHandlers();
    setupUpdateIpc();
    setupQuickWindow();

    // Create main window
    createWindow();

    // after a delay so the backend and window settle first (codesign check included); then every 6 h
    setTimeout(() => getUpdater().start({ delay: 0 }), 5000);

    // On macOS, recreate window when dock icon is clicked
    app.on('activate', () => {
      // not getAllWindows(): a hidden quick window (#251) would count
      if (!mainWindow) {
        createWindow();
      }
    });
  } catch (error) {
    console.error('[Electron] Failed to start application:', error);
    dialog
      .showMessageBox({
        type: 'error',
        title: 'Startup Error',
        message: `Failed to start ${APP_NAME}`,
        detail: error.message,
        buttons: ['OK'],
      })
      .catch((err) => console.error('[Electron] Failed to show error dialog:', err))
      .finally(() => app.quit());
  }
});

// Quit when all windows are closed
app.on('window-all-closed', () => {
  // On macOS, keep app running until explicit quit
  if (process.platform !== 'darwin') {
    stopBackendServer();
    app.quit();
  }
});

// Cleanup before quit
app.on('before-quit', () => {
  globalShortcut.unregisterAll();
  updater?.installOnQuit();
  stopBackendServer();
});

// Handle crashes
app.on('render-process-gone', (event, webContents, details) => {
  console.error('[Electron] Render process gone:', details);
  if (mainWindow && !mainWindow.isDestroyed()) {
    dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: 'Application Crash',
      message: 'The application has crashed.',
      detail: `Reason: ${details.reason}`,
      buttons: ['OK'],
    });
  }
});

// Prevent multiple instances
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });
}
