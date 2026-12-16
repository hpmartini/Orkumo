import fs from 'fs';
import { randomUUID } from 'crypto';
import { getDataFilePath, ensureDataDirectory } from './dataPath.js';
import { DEFAULT_OWNER_NAME, GROUPING_REV } from '../schemas/agentViewSettings.js';

// Settings file path - stored in persistent data directory
const SETTINGS_FILE = getDataFilePath('settings.json');

/**
 * Default settings structure
 */
const defaultSettings = {
  favorites: [], // Array of app IDs that are favorited (order matters for manual sort)
  archived: [], // Array of app IDs that are archived (= disabled projects: hidden everywhere)
  customPorts: {}, // Map of appId -> port number
  customNames: {}, // Map of appId -> custom name
  projectMerges: {}, // Map of source project id -> target project id (source folds into target)
  customProjects: [], // User-defined projects: [{ id: 'custom-<uuid>', name, paths: [git roots] }]
  preferredIDEs: {}, // Map of appId -> preferred IDE id
  favoritesSortMode: 'manual', // 'manual' | 'alpha-asc' | 'alpha-desc'
  apiKeys: {}, // Map of provider -> API key (e.g. { provider: "key" })
  keyboardShortcuts: {}, // Custom keyboard shortcut overrides
  linkTarget: 'builtin', // Where clicked links open (#140): 'builtin' (split) | 'side' | 'system'
  linkKeys: { cmd: 'system', middle: 'system', shift: 'side', alt: 'builtin' }, // per click gesture
  remoteAccess: false, // Remote/cluster access (tailscale serve), applied at server start (remoteAccess.js)
  autoUpdate: true, // Desktop app: check/download updates automatically (read by electron/updater.js)
  agentView: {}, // Claude Code agent view preferences (grouping, layout, dispatch defaults)
  board: {}, // Agent task board: GitHub project source + slice favorites/order/hidden
  version: 1, // Settings schema version for future migrations
};

/**
 * Default Claude Code agent view preferences
 */
export const DEFAULT_AGENT_VIEW_SETTINGS = {
  grouping: 'state', // 'state' | 'project' | 'directory' | 'none'
  // Revision of the stored grouping; 2 = the rail groups by state (Needs you / Running /
  // Finished). A stored 'project' from before it is migrated once, then the marker keeps a
  // later choice of 'project' (settingsService.js, readSettings)
  groupingRev: GROUPING_REV,
  layout: 'tabs', // 'tabs' | 'columns' | 'rows' | 'grid'
  scopeCwd: null, // Only show sessions started under this path (claude agents --cwd)
  taskCwd: null, // Start directory of new tasks (`~` = home); null: rail selection / last pick
  collapsedGroups: [],
  notifications: true,
  desktopNotifications: false,
  // General Director: session name or id (unique prefix) of the popover's chat
  generalDirector: 'General-Director',
  // Orchestrator sessions (orchestratorService.js): row id, transcript uuid or pane id
  orchestrators: [],
  orchestratorRoles: {}, // orchestrator session key -> role id (roles/<id>.md)
  handoffResetTokens: 150000, // context size above which a pane offers Handoff + Reset
  ownerName: DEFAULT_OWNER_NAME, // who the orchestrator templates name (orchestratorService.js)
  cardDensity: 'comfortable', // 'comfortable' | 'compact'
  // Card element -> slot (#159); mirrors DEFAULT_AGENT_CARD_FIELDS in types.ts
  cardFields: {
    issue: 'left',
    pr: 'left',
    project: 'row2',
    branch: 'row2',
    git: 'row2',
    metrics: 'row3',
    status: 'row4',
    links: 'details',
    servers: 'details',
    subagents: 'details',
    harness: 'title',
  },
  disabled: false, // Mirrors the CLI `disableAgentView` setting
  chatSubmitKey: 'mod+enter', // 'enter' | 'mod+enter': key that sends a chat message (#189)
  threadTabs: false, // chat pane: horizontal thread tabs instead of the thread list (setting)
  planInChat: false, // chat pane: plan in the side panel; true puts it back into the conversation
  backgroundInChat: false, // chat pane: shells and sub-agents in the side panel; true: in the conversation
  dispatch: {
    harness: 'omp', // default harness of new agents (#195); Claude Code stays one pick away
    model: null,
    effort: null,
    permissionMode: null,
    agent: null,
    skipPermissions: false,
    allowSkipPermissions: false,
    restricted: false,
    settings: null,
    addDirs: [],
    pluginDirs: [],
    mcpConfigs: [],
    strictMcpConfig: false,
    fallbackModel: null,
  },
  version: 1,
};

/**
 * Default agent task board settings (MACC = users/hpmartini/projects/4)
 */
export const DEFAULT_BOARD_SETTINGS = {
  source: { owner: 'hpmartini', number: 4 },
  favorites: [],
  order: [],
  hidden: [],
};

/**
 * Ensures the data directory and settings file exist
 */
function ensureSettingsFile() {
  ensureDataDirectory();
  if (!fs.existsSync(SETTINGS_FILE)) {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(defaultSettings, null, 2));
  }
}

// Keys of the removed project contexts (#97); only the migration below still names them
const CONTEXT_KEYS = ['contexts', 'activeContextId', 'contextState'];
// a read-only data dir fails on every read: say it once
let dropFailed = false;

/**
 * Drops the project context keys once. The file is backed up first (`settings.json.bak-<time>`,
 * like directoryMigration.js) and rewritten, so the backup is not repeated. Favorites, board
 * slices and agent tabs of the last active context stay; those parked for the other contexts
 * remain only in the backup.
 */
export function dropContexts(settings, file = SETTINGS_FILE) {
  if (!CONTEXT_KEYS.some((k) => k in settings)) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = `${file}.bak-${stamp}`;
  const tmp = `${file}.${process.pid}.tmp`;
  const kept = Object.fromEntries(
    Object.entries(settings).filter(([k]) => !CONTEXT_KEYS.includes(k))
  );
  try {
    fs.copyFileSync(file, backup);
    // temp file + rename: a crash mid-write leaves the old file, not a truncated one
    fs.writeFileSync(tmp, JSON.stringify(kept, null, 2));
    fs.renameSync(tmp, file);
  } catch (error) {
    // the keys stay in the file, nothing reads them; no backup piles up on every read
    for (const f of [tmp, backup]) fs.rmSync(f, { force: true });
    if (!dropFailed) console.error('[Settings] project contexts kept, rewrite failed:', error);
    dropFailed = true;
    return;
  }
  for (const k of CONTEXT_KEYS) delete settings[k];
  console.log(`[Settings] project contexts removed (backup suffix .bak-${stamp})`);
}

/**
 * Read settings from file with automatic migration
 * @returns {object} Settings object
 */
function readSettings() {
  ensureSettingsFile();
  try {
    const data = fs.readFileSync(SETTINGS_FILE, 'utf-8');
    const loadedSettings = JSON.parse(data);

    // Migrate: project contexts are gone; the active one's values (top level) stay
    dropContexts(loadedSettings);

    // Migrate: Ensure preferredIDEs exists (added in v1.1)
    if (!loadedSettings.preferredIDEs) {
      loadedSettings.preferredIDEs = {};
    }

    // Migrate: Ensure favoritesSortMode exists (added in v1.2)
    if (!loadedSettings.favoritesSortMode) {
      loadedSettings.favoritesSortMode = 'manual';
    }

    // Migrate: Ensure apiKeys exists (added in v1.3)
    if (!loadedSettings.apiKeys) {
      loadedSettings.apiKeys = {};
    }

    // Migrate: Ensure keyboardShortcuts exists (added in v1.6)
    if (!loadedSettings.keyboardShortcuts) {
      loadedSettings.keyboardShortcuts = {};
    }

    // Migrate: Ensure agentView exists (added in v1.7)
    if (!loadedSettings.agentView || typeof loadedSettings.agentView !== 'object') {
      loadedSettings.agentView = {};
    }

    // Migrate: Ensure board exists (added in v1.8)
    if (!loadedSettings.board || typeof loadedSettings.board !== 'object') {
      loadedSettings.board = {};
    }

    // Migrate: card details open only via the card chevron; drop the old setting and its #242 marker
    delete loadedSettings.agentView.cardDetails;
    delete loadedSettings.agentView.cardDetailsMigrated;

    // Migrate: the rail groups by state (Needs you / Running / Finished), not by project. A
    // stored 'project' without the marker is the old default and becomes 'state' once; the
    // marker is then written with the next settings write and keeps a later choice of
    // 'project'. The marker belongs to the server: a client may send it back, but it does not
    // decide it (updateAgentViewSettings).
    const storedRev = loadedSettings.agentView.groupingRev;
    const groupingRev = Number.isInteger(storedRev) ? storedRev : 0;
    if (!Number.isInteger(storedRev)) delete loadedSettings.agentView.groupingRev;
    if (loadedSettings.agentView.grouping === 'project' && groupingRev < GROUPING_REV) {
      loadedSettings.agentView.grouping = 'state';
      loadedSettings.agentView.groupingRev = GROUPING_REV;
    }

    return { ...defaultSettings, ...loadedSettings };
  } catch (error) {
    console.error('Failed to read settings:', error);
    return { ...defaultSettings };
  }
}

/**
 * Write settings to file
 * @param {object} settings - Settings to write
 */
function writeSettings(settings) {
  ensureSettingsFile();
  try {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
  } catch (error) {
    console.error('Failed to write settings:', error);
    throw error;
  }
}

/**
 * Settings Service - manages user preferences persistence
 */
class SettingsService {
  /**
   * Get all settings
   * @returns {object} All settings
   */
  getSettings() {
    return readSettings();
  }

  /**
   * Get settings for a specific app
   * @param {string} appId - Application ID
   * @returns {object} App-specific settings
   */
  getAppSettings(appId) {
    const settings = readSettings();
    return {
      isFavorite: settings.favorites.includes(appId),
      isArchived: settings.archived.includes(appId),
      customPort: settings.customPorts[appId] || null,
      customName: settings.customNames[appId] || null,
      preferredIDE: settings.preferredIDEs?.[appId] || null,
    };
  }

  /**
   * Toggle favorite status for an app
   * @param {string} appId - Application ID
   * @returns {boolean} New favorite status
   */
  toggleFavorite(appId) {
    const settings = readSettings();
    const index = settings.favorites.indexOf(appId);

    if (index === -1) {
      settings.favorites.push(appId);
    } else {
      settings.favorites.splice(index, 1);
    }

    writeSettings(settings);
    return index === -1; // Returns true if now favorited
  }

  /**
   * Set favorite status for an app
   * @param {string} appId - Application ID
   * @param {boolean} isFavorite - Whether app should be favorited
   * @returns {boolean} New favorite status
   */
  setFavorite(appId, isFavorite) {
    const settings = readSettings();
    const index = settings.favorites.indexOf(appId);

    if (isFavorite && index === -1) {
      settings.favorites.push(appId);
    } else if (!isFavorite && index !== -1) {
      settings.favorites.splice(index, 1);
    }

    writeSettings(settings);
    return isFavorite;
  }

  /**
   * Toggle archive status for an app
   * @param {string} appId - Application ID
   * @returns {boolean} New archive status
   */
  toggleArchive(appId) {
    const settings = readSettings();
    const index = settings.archived.indexOf(appId);

    if (index === -1) {
      settings.archived.push(appId);
      // Remove from favorites when archiving
      const favIndex = settings.favorites.indexOf(appId);
      if (favIndex !== -1) {
        settings.favorites.splice(favIndex, 1);
      }
    } else {
      settings.archived.splice(index, 1);
    }

    writeSettings(settings);
    return index === -1; // Returns true if now archived
  }

  /**
   * Set archive status for an app
   * @param {string} appId - Application ID
   * @param {boolean} isArchived - Whether app should be archived
   * @returns {boolean} New archive status
   */
  setArchive(appId, isArchived) {
    const settings = readSettings();
    const index = settings.archived.indexOf(appId);

    if (isArchived && index === -1) {
      settings.archived.push(appId);
      // Remove from favorites when archiving
      const favIndex = settings.favorites.indexOf(appId);
      if (favIndex !== -1) {
        settings.favorites.splice(favIndex, 1);
      }
    } else if (!isArchived && index !== -1) {
      settings.archived.splice(index, 1);
    }

    writeSettings(settings);
    return isArchived;
  }

  /**
   * Set custom name for an app
   * @param {string} appId - Application ID
   * @param {string|null} name - Custom name or null to clear
   * @returns {string|null} The set name
   */
  setName(appId, name) {
    const settings = readSettings();

    if (name === null || name === undefined || name.trim() === '') {
      delete settings.customNames[appId];
    } else {
      settings.customNames[appId] = name.trim();
    }

    writeSettings(settings);
    return name;
  }

  /**
   * Fold a project into another (`projectMerges`), or undo it with `into` null.
   * The route checks that both exist and the target is active.
   */
  setProjectMerge(id, into) {
    const settings = readSettings();
    const merges = { ...settings.projectMerges };
    if (into) merges[id] = into;
    else delete merges[id];
    settings.projectMerges = merges;
    writeSettings(settings);
    return merges;
  }

  /**
   * Add a user-defined project; paths are validated git roots
   * @param {{name: string, paths: string[]}} input
   */
  addCustomProject({ name, paths }) {
    const settings = readSettings();
    const project = { id: `custom-${randomUUID()}`, name: name.trim(), paths };
    settings.customProjects = [...settings.customProjects, project];
    writeSettings(settings);
    return project;
  }

  /** @returns {object|null} the updated project, null when there is none with this id */
  updateCustomProject(id, { name, paths }) {
    const settings = readSettings();
    const current = settings.customProjects.find((p) => p.id === id);
    if (!current) return null;
    const next = {
      ...current,
      ...(name ? { name: name.trim() } : {}),
      ...(paths ? { paths } : {}),
    };
    settings.customProjects = settings.customProjects.map((p) => (p.id === id ? next : p));
    writeSettings(settings);
    return next;
  }

  /** Drops the project and every override naming it; projects merged into it come back */
  deleteCustomProject(id) {
    const settings = readSettings();
    if (!settings.customProjects.some((p) => p.id === id)) return false;
    settings.customProjects = settings.customProjects.filter((p) => p.id !== id);
    settings.projectMerges = Object.fromEntries(
      Object.entries(settings.projectMerges).filter(([from, to]) => from !== id && to !== id)
    );
    settings.archived = settings.archived.filter((a) => a !== id);
    settings.favorites = settings.favorites.filter((f) => f !== id);
    writeSettings(settings);
    return true;
  }

  /**
   * Bulk import settings (for migration from localStorage)
   * @param {object} importData - Settings to import
   * @returns {object} Merged settings
   */
  importSettings(importData) {
    const settings = readSettings();

    // Merge arrays (deduplicate)
    if (Array.isArray(importData.favorites)) {
      settings.favorites = [...new Set([...settings.favorites, ...importData.favorites])];
    }
    if (Array.isArray(importData.archived)) {
      settings.archived = [...new Set([...settings.archived, ...importData.archived])];
    }

    // Merge objects
    if (importData.customPorts && typeof importData.customPorts === 'object') {
      settings.customPorts = { ...settings.customPorts, ...importData.customPorts };
    }
    if (importData.customNames && typeof importData.customNames === 'object') {
      settings.customNames = { ...settings.customNames, ...importData.customNames };
    }

    writeSettings(settings);
    return settings;
  }

  /**
   * Clear all settings (reset to defaults)
   */
  clearAll() {
    writeSettings(defaultSettings);
    return defaultSettings;
  }

  /**
   * Set favorites sort mode
   * @param {'manual' | 'alpha-asc' | 'alpha-desc'} mode - Sort mode
   * @returns {string} The set mode
   */
  setFavoritesSortMode(mode) {
    const validModes = ['manual', 'alpha-asc', 'alpha-desc'];
    if (!validModes.includes(mode)) {
      throw new Error(`Invalid sort mode: ${mode}`);
    }

    const settings = readSettings();
    settings.favoritesSortMode = mode;
    writeSettings(settings);
    return mode;
  }

  /**
   * Get favorites sort mode
   * @returns {string} Current sort mode
   */
  getFavoritesSortMode() {
    const settings = readSettings();
    return settings.favoritesSortMode || 'manual';
  }

  /**
   * Reorder favorites array
   * @param {string[]} newOrder - New order of favorite app IDs
   * @returns {string[]} The new favorites array
   */
  reorderFavorites(newOrder) {
    const settings = readSettings();

    // Validate that all IDs in newOrder are currently favorites
    const currentFavorites = new Set(settings.favorites);
    const isValid = newOrder.every((id) => currentFavorites.has(id));

    if (!isValid || newOrder.length !== settings.favorites.length) {
      throw new Error('Invalid favorites order: IDs must match current favorites');
    }

    settings.favorites = newOrder;
    writeSettings(settings);
    return newOrder;
  }

  /**
   * Remove settings for apps that no longer exist
   * @param {string[]} validAppIds - List of valid app IDs
   */
  cleanupOrphanedSettings(validAppIds) {
    const settings = readSettings();
    const validSet = new Set(validAppIds);

    // Clean up favorites
    settings.favorites = settings.favorites.filter((id) => validSet.has(id));

    // Clean up archived
    settings.archived = settings.archived.filter((id) => validSet.has(id));

    // Clean up custom ports
    for (const appId of Object.keys(settings.customPorts)) {
      if (!validSet.has(appId)) {
        delete settings.customPorts[appId];
      }
    }

    // Clean up custom names
    for (const appId of Object.keys(settings.customNames)) {
      if (!validSet.has(appId)) {
        delete settings.customNames[appId];
      }
    }

    // Clean up preferred IDEs
    if (settings.preferredIDEs) {
      for (const appId of Object.keys(settings.preferredIDEs)) {
        if (!validSet.has(appId)) {
          delete settings.preferredIDEs[appId];
        }
      }
    }

    writeSettings(settings);
    return settings;
  }

  /**
   * Get keyboard shortcuts
   * @returns {object} Keyboard shortcuts configuration
   */
  getKeyboardShortcuts() {
    const settings = readSettings();
    return settings.keyboardShortcuts || {};
  }

  /**
   * Update keyboard shortcuts
   * @param {object} shortcuts - Keyboard shortcuts configuration
   * @returns {object} Updated settings
   */
  updateKeyboardShortcuts(shortcuts) {
    const settings = readSettings();
    settings.keyboardShortcuts = shortcuts;
    writeSettings(settings);
    return settings;
  }

  /**
   * Set where clicked links open (#140)
   * @param {'builtin'|'system'} target - validated by the route
   * @returns {'builtin'|'system'}
   */
  setLinkTarget(target) {
    const settings = readSettings();
    settings.linkTarget = target;
    writeSettings(settings);
    return target;
  }

  /**
   * Where each click gesture opens a link (Cmd/Ctrl, Shift, Option, middle button)
   * @param {{cmd: string, shift: string, alt: string, middle: string}} keys - validated by the route
   */
  setLinkKeys(keys) {
    const settings = readSettings();
    settings.linkKeys = keys;
    writeSettings(settings);
    return keys;
  }

  /**
   * Desktop app: check and download updates automatically (electron/updater.js reads settings.json)
   * @param {boolean} enabled - validated by the route
   * @returns {boolean}
   */
  setAutoUpdate(enabled) {
    const settings = readSettings();
    settings.autoUpdate = enabled;
    writeSettings(settings);
    return enabled;
  }

  /**
   * Remote/cluster access; the server applies it on its next start (remoteAccess.applyRemoteSetting)
   * @param {boolean} enabled - validated by the route
   * @returns {boolean}
   */
  setRemoteAccess(enabled) {
    const settings = readSettings();
    settings.remoteAccess = enabled;
    writeSettings(settings);
    return enabled;
  }

  /**
   * Get Claude Code agent view preferences merged with defaults
   * @returns {object}
   */
  getAgentViewSettings() {
    const settings = readSettings();
    const all =
      settings.agentView && typeof settings.agentView === 'object' ? settings.agentView : {};
    // #252 stored a main agent with keep-alive; it is not read any more and leaves on the next write
    const stored = { ...all };
    delete stored.mainAgent;
    return {
      ...DEFAULT_AGENT_VIEW_SETTINGS,
      ...stored,
      dispatch: { ...DEFAULT_AGENT_VIEW_SETTINGS.dispatch, ...(stored.dispatch || {}) },
      cardFields: { ...DEFAULT_AGENT_VIEW_SETTINGS.cardFields, ...(stored.cardFields || {}) },
    };
  }

  /**
   * Update agent view preferences (shallow merge, dispatch and cardFields merged one level deeper)
   * @param {object} partial
   * @returns {object} Updated preferences
   */
  updateAgentViewSettings(partial) {
    const settings = readSettings();
    const current = this.getAgentViewSettings();
    const next = {
      ...current,
      ...partial,
      // The migration marker is the server's own: it says which grouping revision the stored
      // value was written under. A client may send it back (the schema accepts it), but it
      // must not pin it.
      groupingRev: current.groupingRev,
      dispatch: { ...current.dispatch, ...(partial?.dispatch || {}) },
      cardFields: { ...current.cardFields, ...(partial?.cardFields || {}) },
    };
    settings.agentView = next;
    writeSettings(settings);
    return next;
  }

  /**
   * Get agent task board settings merged with defaults
   * @returns {{source: {owner: string, number: number}, favorites: string[], order: string[], hidden: string[]}}
   */
  getBoardSettings() {
    const stored = readSettings().board || {};
    return {
      ...DEFAULT_BOARD_SETTINGS,
      ...stored,
      source: { ...DEFAULT_BOARD_SETTINGS.source, ...(stored.source || {}) },
    };
  }

  /**
   * Update board settings (shallow merge of validated partial)
   * @param {object} partial - { source?, favorites?, order?, hidden? }
   * @returns {object} Full updated board settings
   */
  updateBoardSettings(partial) {
    const settings = readSettings();
    const next = { ...this.getBoardSettings(), ...partial };
    settings.board = next;
    writeSettings(settings);
    return next;
  }
}

// Export singleton instance
export const settingsService = new SettingsService();
export default SettingsService;
