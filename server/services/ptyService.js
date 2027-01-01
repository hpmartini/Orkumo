/**
 * PTY Service - Manages pseudo-terminal sessions for real terminal emulation.
 *
 * Every PTY runs in a holder process of its own (`heldPty.js`), so restarting the server, an
 * update or quitting Electron only detaches it; the server holds no PTY master. `kind` says what
 * ends it: an `agent` pane's PTY ends only when stopped, a `terminal` (shell, `claude attach`
 * view) when no socket reclaims it (`index.js`), a `delivery` (`claude attach` typing a reply)
 * when its reply is in.
 */
import fs from 'fs';
import { EventEmitter } from 'events';
import { exec } from 'child_process';
import { paneEnv, paneIdOf, ptyBaseEnv } from '../../config/ptyEnv.js';
import { connectHeldPty, heldPtySockets, removeStaleSocket, spawnHeldPty } from './heldPty.js';
import { TOKEN_VAR, newToken } from './sessionToken.js';

// Store active PTY sessions
const ptySessions = new Map();
/** Output kept per PTY, replayed to a client that reattaches */
const BACKLOG_CHARS = 512 * 1024;

// Event emitter for PTY events
export const ptyEvents = new EventEmitter();

/** An agent PTY that printed this recently counts as working (TUI spinners repaint several times a second) */
export const PTY_ACTIVE_MS = 3000;
/** Output this soon after input or a resize is its echo or repaint, not the agent working */
const ECHO_MS = 300;

/**
 * Stamps `outputAt` on an agent pane's PTY; emits `activity` `{ sessionId, active }` when its output
 * starts and once it has been quiet for `PTY_ACTIVE_MS`, so listeners need not poll.
 */
function noteOutput(session) {
  const now = Date.now();
  if (now - (session.inputAt ?? 0) < ECHO_MS) return;
  session.outputAt = now;
  if (session.activityTimer) return;
  ptyEvents.emit('activity', { sessionId: session.id, active: true });
  const settle = () => {
    const left = session.outputAt + PTY_ACTIVE_MS - Date.now();
    if (left > 0) {
      session.activityTimer = setTimeout(settle, left);
      session.activityTimer.unref?.();
      return;
    }
    session.activityTimer = null;
    if (ptySessions.get(session.id) === session) {
      ptyEvents.emit('activity', { sessionId: session.id, active: false });
    }
  };
  session.activityTimer = setTimeout(settle, PTY_ACTIVE_MS);
  session.activityTimer.unref?.();
}

/**
 * Detect the best available shell - called lazily to ensure env is fully set up
 * @returns {string} Path to shell binary
 */
function detectShell() {
  // List of shells to try in order of preference
  const shellCandidates = [
    process.env.SHELL, // User's configured shell
    '/bin/zsh',
    '/bin/bash',
    '/bin/ash',
    '/bin/sh',
  ].filter(Boolean);

  for (const shell of shellCandidates) {
    if (shell && fs.existsSync(shell)) {
      try {
        // Verify shell is executable
        fs.accessSync(shell, fs.constants.X_OK);
        return shell;
      } catch {
        // Shell exists but not executable, try next
        continue;
      }
    }
  }

  // Last resort - sh should always exist
  return '/bin/sh';
}

// Detect shell on startup for logging
const defaultShell = detectShell();
console.log(`[PTY] Service initialized with default shell: ${defaultShell}`);

/**
 * What a PTY runs: `options.command` or the login shell, in `cwd` (a missing one falls back to
 * /tmp or $HOME), with an env for an interactive xterm.js color terminal. An agent pane's PTY
 * (`sessionId` = `agent-<pane>-<ts>`) gets ORKUMO_PANE_ID=<pane>, whatever it runs: the `orkumo`
 * CLI names its pane to the server (X-Orkumo-Pane), the handoff marker is keyed by it.
 */
function spawnSpec(cwd, options = {}, sessionId = '') {
  let workingDir = cwd;
  if (!fs.existsSync(workingDir)) {
    console.warn(`[PTY] CWD ${workingDir} doesn't exist, using fallback`);
    workingDir = fs.existsSync('/tmp') ? '/tmp' : process.env.HOME || '/';
  }

  // Use custom command or default shell
  const command = options.command || defaultShell;
  const isCustomCommand = !!options.command;

  // Prepare command arguments
  let commandArgs = options.args || [];
  if (!isCustomCommand) {
    // Use -l for login shell to ensure proper initialization (zsh and bash)
    commandArgs = command.includes('zsh') || command.includes('bash') ? ['--login'] : [];
  }

  console.log(
    `[PTY] Creating session with command: ${command}, args: ${JSON.stringify(commandArgs)}, cwd: ${workingDir}`
  );

  // Re-detect shell at spawn time to ensure we use the best available
  // CLAUDE_CLI_PATH pins the binary, like agentService.resolveClaudeBinary (review stubs, #236)
  const shellToUse = !isCustomCommand
    ? detectShell()
    : command === 'claude' && process.env.CLAUDE_CLI_PATH
      ? process.env.CLAUDE_CLI_PATH
      : command;

  // Build a clean environment for the PTY
  // Ensure PATH includes common binary locations
  const homeDir = process.env.HOME || '/root';
  const basePaths = [
    `${homeDir}/.nvm/versions/node`, // Will be expanded below
    `${homeDir}/.bun/bin`,
    `${homeDir}/.local/bin`,
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ];

  // Add NVM paths if they exist
  const nvmPaths = [];
  try {
    const nvmNodeDir = `${homeDir}/.nvm/versions/node`;
    if (fs.existsSync(nvmNodeDir)) {
      const versions = fs.readdirSync(nvmNodeDir).filter((v) => v.startsWith('v'));
      versions
        .sort()
        .reverse()
        .forEach((v) => {
          const binPath = `${nvmNodeDir}/${v}/bin`;
          if (fs.existsSync(binPath)) {
            nvmPaths.push(binPath);
          }
        });
    }
  } catch {
    // Ignore NVM detection errors
  }

  // Build enhanced PATH - NVM first, then base paths, then existing PATH
  const existingPath = process.env.PATH || '';
  const enhancedPath = [...nvmPaths, ...basePaths.filter((p) => fs.existsSync(p)), existingPath]
    .filter(Boolean)
    .join(':');

  // The launcher's terminal identity and color opt-outs stay out (config/ptyEnv.js); a PTY is
  // an interactive xterm.js color terminal (TERM/COLORTERM below); options.env may still set them.
  const ptyEnv = {
    ...ptyBaseEnv(),
    ...options.env,
    ...paneEnv(sessionId),
    // an agent proves with it that a report is its own; new on every start (sessionToken.js)
    ...(paneIdOf(sessionId) && { [TOKEN_VAR]: newToken() }),
    // options.pathPrefix: dirs searched first (orchestrator panes find the `orkumo` CLI)
    PATH: [...(options.pathPrefix || []), enhancedPath].join(':'),
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    HOME: homeDir,
    USER: process.env.USER || 'root',
    SHELL: shellToUse,
    // Ensure these are set for proper shell initialization
    LANG: process.env.LANG || 'en_US.UTF-8',
    LC_ALL: process.env.LC_ALL || process.env.LANG || 'en_US.UTF-8',
  };

  console.log(`[PTY] Spawning shell: ${shellToUse}, cwd: ${workingDir}`);
  return {
    command,
    file: shellToUse,
    args: commandArgs,
    cwd: workingDir,
    env: ptyEnv,
    type: isCustomCommand ? 'custom' : 'shell',
  };
}

function spawnErrorMessage(command, error) {
  if (!error.message.includes('posix_spawnp') && !error.message.includes('spawn'))
    return error.message;
  // posix_spawnp also fails when node-pty's own `spawn-helper` lost its
  // executable bit during bun install - in that case *every* terminal
  // fails, not just this command, so point at the repair step.
  return (
    `Failed to start shell (${command}). ` +
    `The command may not exist on PATH, or node-pty's spawn-helper is not executable. ` +
    `If no terminal works at all, run "bun run postinstall" to repair it.`
  );
}

/** Registers held `session` and relays its output and exit as ptyEvents */
function addSession(session) {
  const { id: sessionId, pty: ptyProcess } = session;
  // A reconnect reuses the sessionId and replaces this PTY; a replaced PTY must not
  // talk to (or unregister) its successor, or the new terminal shows output but drops input.
  const isCurrent = () => ptySessions.get(sessionId) === session;

  ptyProcess.onData((data) => {
    if (!isCurrent()) return;
    session.backlog += data;
    if (session.backlog.length > BACKLOG_CHARS)
      session.backlog = session.backlog.slice(-BACKLOG_CHARS);
    if (paneIdOf(sessionId)) noteOutput(session);
    ptyEvents.emit('data', { sessionId, data });
  });

  ptyProcess.onExit(({ exitCode, signal }) => {
    if (!isCurrent()) return;
    ptyEvents.emit('exit', { sessionId, exitCode, signal, kind: session.kind });
    ptySessions.delete(sessionId);
  });

  ptySessions.set(sessionId, session);
}

/**
 * Opens a terminal PTY (shell, `claude attach` view): reattaches to the one still running under
 * `sessionId` (a shell pane's id is stable: `shell:<n>:<cwd>`), else starts it in a holder.
 * @returns {Promise<object>} like `openAgentPty`
 */
export async function openTerminalPty(
  sessionId,
  cwd = process.env.HOME,
  cols = 80,
  rows = 24,
  options = {}
) {
  while (startingTerminals.has(sessionId)) await startingTerminals.get(sessionId);
  // no await from here until the start is registered
  const running = ptySessions.get(sessionId);
  if (running?.kind === 'terminal')
    return { success: true, reattached: true, ...sessionInfo(running) };
  // a second holder would take the agent's socket over
  if (running) return { success: false, error: 'This id runs an agent, not a terminal' };
  const start = startHeldSession(sessionId, cwd, cols, rows, options, 'terminal');
  startingTerminals.set(sessionId, start);
  try {
    return await start;
  } finally {
    startingTerminals.delete(sessionId);
  }
}

/** Terminals whose holder is starting: a second socket for the id waits for it */
const startingTerminals = new Map();

/** A held PTY as a session (`hello`: what its holder reported; an older holder ran agents only) */
function addHeldSession(held) {
  const { hello } = held;
  addSession({
    id: hello.id,
    pty: held,
    kind: hello.kind ?? 'agent',
    cwd: hello.cwd,
    shell: hello.file,
    type: 'custom',
    createdAt: hello.createdAt,
    // the holder reports the pane id it started the agent with; an older holder says nothing
    paneEnvSet: hello.envPaneId === undefined ? undefined : hello.envPaneId === paneIdOf(hello.id),
    tokenHash: hello.tokenHash ?? null,
    backlog: hello.backlog,
    cols: hello.cols,
    rows: hello.rows,
  });
  held.start();
}

async function startHeldSession(sessionId, cwd, cols, rows, options, kind = 'agent') {
  try {
    const spec = spawnSpec(cwd, options, sessionId);
    const held = await spawnHeldPty({
      id: sessionId,
      kind,
      file: spec.file,
      args: spec.args,
      cwd: spec.cwd,
      cols,
      rows,
      env: spec.env,
    });
    addHeldSession(held);
    const paneId = paneIdOf(sessionId);
    if (paneId) ptyEvents.emit('pane-started', paneId);
    return {
      success: true,
      reattached: false,
      sessionId,
      pid: held.pid,
      shell: spec.file,
      type: spec.type,
      cwd: spec.cwd,
    };
  } catch (error) {
    console.error(`[PTY] Failed to start ${kind} ${sessionId}:`, error);
    return { success: false, error: spawnErrorMessage(options.command || defaultShell, error) };
  }
}

/** The running agent PTY of pane `paneId` (PTY ids are `agent-<pane>-<ts>`), null when none runs */
function runningPanePty(paneId) {
  let found = null;
  for (const session of ptySessions.values()) {
    if (session.kind !== 'agent' || paneIdOf(session.id) !== paneId) continue;
    if (!found || session.createdAt > found.createdAt) found = session;
  }
  return found && sessionInfo(found);
}

/** Hash of the session token the agent in pane `paneId` was started with; null: none (or no agent) */
export function paneTokenHash(paneId) {
  const running = runningPanePty(paneId);
  return (running && ptySessions.get(running.sessionId)?.tokenHash) || null;
}

/** What a (re)attaching socket learns about a running PTY */
const sessionInfo = (session) => ({
  sessionId: session.id,
  pid: session.pty.pid,
  cwd: session.cwd,
  shell: session.shell,
  type: session.type,
  cols: session.cols,
  rows: session.rows,
  backlog: session.backlog,
});

/**
 * Does pane `paneId` run an agent terminal the server can type into? Only the agent PTY counts
 * (`runningPanePty`), not a terminal (shell, attach view) that carries the pane's name: typeIntoPanePty
 * types into the former alone.
 */
export function paneHasAgentPty(paneId) {
  return runningPanePty(paneId) !== null;
}

/** Agent panes whose PTY is starting: a second socket for the pane waits for it */
const startingPanes = new Map();

/**
 * Opens the PTY of an agent pane (`sessionId` = `agent-<pane>-<ts>`): reattaches to the one still
 * running for the pane (it was closed, the page or the server reloaded), else starts the agent in
 * a holder process, so it outlives pane and server. Concurrent calls for a pane share one start.
 * @returns {Promise<object>} `{ success, reattached, sessionId, pid, shell, type, cwd, backlog?, cols?, rows? }`
 *   or `{ success: false, error }`
 */
export async function openAgentPty(sessionId, cwd, cols, rows, options) {
  const paneId = paneIdOf(sessionId);
  if (!paneId) return startHeldSession(sessionId, cwd, cols, rows, options);
  while (startingPanes.has(paneId)) await startingPanes.get(paneId);
  // no await from here until the start is registered
  const running = runningPanePty(paneId);
  if (running) return { success: true, reattached: true, ...running };
  // a second holder would take the terminal's socket over
  if (ptySessions.get(sessionId)?.kind === 'terminal')
    return { success: false, error: 'This id runs a terminal, not an agent' };
  const start = startHeldSession(sessionId, cwd, cols, rows, options);
  startingPanes.set(paneId, start);
  try {
    return await start;
  } finally {
    startingPanes.delete(paneId);
  }
}

/**
 * Reconnects to the PTYs whose holders outlived the previous server; await before serving. A
 * delivery cut off by the restart ends (the queue retries it); terminals are returned, the caller
 * ends those no socket reclaims.
 * @returns {Promise<{ sessionId: string, pid: number }[]>} the restored terminals
 */
export async function restoreHeldPtys() {
  const terminals = [];
  await Promise.all(
    heldPtySockets().map(async (socketPath) => {
      try {
        const held = await connectHeldPty(socketPath);
        const kind = held.hello.kind ?? 'agent';
        if (kind === 'delivery') {
          held.kill();
          return;
        }
        addHeldSession(held);
        if (kind === 'terminal') terminals.push({ sessionId: held.hello.id, pid: held.pid });
        console.log(`[PTY] Reconnected ${kind} ${held.hello.id} (pid ${held.pid})`);
      } catch (error) {
        if (error.code === 'ECONNREFUSED' || error.code === 'ENOENT') removeStaleSocket(socketPath);
        else console.warn(`[PTY] PTY holder ${socketPath} not reachable:`, error.message);
      }
    })
  );
  return terminals;
}

/**
 * Write data to a PTY session
 * @param {string} sessionId - Session identifier
 * @param {string} data - Data to write
 */
export function writeToPty(sessionId, data) {
  const session = ptySessions.get(sessionId);
  if (session && session.pty) {
    session.pty.write(data);
    session.inputAt = Date.now();
    return true;
  }
  return false;
}

/**
 * Resize a PTY session
 * @param {string} sessionId - Session identifier
 * @param {number} cols - New column count
 * @param {number} rows - New row count
 */
export function resizePty(sessionId, cols, rows) {
  const session = ptySessions.get(sessionId);
  if (session && session.pty) {
    session.pty.resize(cols, rows);
    session.cols = cols;
    session.rows = rows;
    session.inputAt = Date.now();
    return true;
  }
  return false;
}

/** Ends every PTY of agent pane `paneId` (Stop on a detached agent); returns how many */
export function killPanePtys(paneId) {
  let killed = 0;
  for (const id of [...ptySessions.keys()]) {
    if (paneIdOf(id) !== paneId || !killPtySession(id)) continue;
    killed += 1;
    // the killed PTY is forgotten, so its own exit is not reported: an open pane must learn of it
    ptyEvents.emit('exit', {
      sessionId: id,
      exitCode: null,
      signal: null,
      kind: 'agent',
      stopped: true,
    });
  }
  ptyEvents.emit('pane-ended', paneId);
  return killed;
}

/**
 * Types `text` into the running agent of pane `paneId` and submits it, like a paste into its
 * terminal: bracketed paste keeps a multi-line message one message, Enter follows separately
 * (a TUI treats an Enter in the same chunk as part of the paste). Control characters other than
 * tab / newline are dropped: an ESC would end the paste and send raw keys. false when no agent runs.
 */
export function typeIntoPanePty(paneId, text) {
  const running = runningPanePty(paneId);
  if (!running) return false;
  // eslint-disable-next-line no-control-regex
  const safe = text.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
  writeToPty(running.sessionId, `\x1b[200~${safe}\x1b[201~`);
  setTimeout(() => writeToPty(running.sessionId, '\r'), 80);
  return true;
}

/**
 * Kill a PTY session
 * @param {string} sessionId - Session identifier
 * @param {number} [pid] - Only kill if the session still runs this PTY (a reconnect may have replaced it)
 */
export function killPtySession(sessionId, pid) {
  const session = ptySessions.get(sessionId);
  if (session && session.pty && (pid === undefined || session.pty.pid === pid)) {
    try {
      session.pty.kill();
    } catch {
      // Already dead
    }
    ptySessions.delete(sessionId);
    return true;
  }
  return false;
}

/**
 * Get all active PTY sessions
 * @returns {Array} Active session info (with the command the terminal runs: it names the harness
 *   of a pane whose row is missing - the delivery probe reads it)
 */
export function getAllPtySessions() {
  return Array.from(ptySessions.entries()).map(([id, session]) => ({
    id,
    cwd: session.cwd,
    pid: session.pty?.pid,
    createdAt: session.createdAt,
    outputAt: session.outputAt ?? null,
    paneEnvSet: session.paneEnvSet,
    shell: session.shell ?? null,
  }));
}

/**
 * Check if a PTY session exists
 * @param {string} sessionId - Session identifier
 * @returns {boolean}
 */
export function hasPtySession(sessionId) {
  return ptySessions.has(sessionId);
}

/**
 * Check if Claude Code CLI is installed
 * @returns {Promise<{installed: boolean, path?: string, version?: string, error?: string}>}
 */
export function detectClaudeCLI() {
  return new Promise((resolve) => {
    let isResolved = false;
    let currentProcess = null;

    // Common installation locations for Claude CLI
    const home = process.env.HOME || '/root';
    const commonPaths = [
      `${home}/.bun/bin/claude`,
      `${home}/.claude/local/claude`,
      `${home}/.local/bin/claude`,
      '/usr/local/bin/claude',
      '/usr/bin/claude',
    ];

    // Set overall timeout with process cleanup
    const timeout = setTimeout(() => {
      if (!isResolved) {
        isResolved = true;
        if (currentProcess) {
          try {
            currentProcess.kill('SIGTERM');
          } catch (e) {
            // Process may have already exited
          }
        }
        resolve({ installed: false, error: 'Detection timeout' });
      }
    }, 5000);

    const resolveWith = (result) => {
      if (isResolved) return;
      isResolved = true;
      clearTimeout(timeout);
      if (currentProcess) {
        try {
          currentProcess.kill('SIGTERM');
        } catch (e) {
          // Process may have already exited
        }
      }
      resolve(result);
    };

    // First, check common installation paths directly (faster and more reliable)
    for (const claudePath of commonPaths) {
      if (fs.existsSync(claudePath)) {
        // Found it! Try to get version
        currentProcess = exec(`"${claudePath}" --version`, { timeout: 5000 }, (vError, vStdout) => {
          resolveWith({
            installed: true,
            path: claudePath,
            version: vError ? 'unknown' : vStdout.trim(),
          });
        });
        return;
      }
    }

    // If not found in common paths, try 'which claude' with extended PATH
    const extendedPath = [
      `${home}/.bun/bin`,
      `${home}/.claude/local`,
      `${home}/.local/bin`,
      '/usr/local/bin',
      process.env.PATH || '',
    ].join(':');

    currentProcess = exec(
      'which claude',
      { timeout: 5000, env: { ...process.env, PATH: extendedPath } },
      (error, stdout) => {
        if (isResolved) return;

        if (error) {
          resolveWith({ installed: false });
          return;
        }

        const foundPath = stdout.trim();

        // Get version
        currentProcess = exec(`"${foundPath}" --version`, { timeout: 5000 }, (vError, vStdout) => {
          resolveWith({
            installed: true,
            path: foundPath,
            version: vError ? 'unknown' : vStdout.trim(),
          });
        });
      }
    );
  });
}
