/**
 * Agent Service - browser-side counterpart of `claude agents` (Claude Code agent view).
 *
 * Wraps the Claude Code CLI (`claude --bg`, `claude agents --json`, `claude logs|stop|respawn|rm`,
 * `claude daemon ...`) and the on-disk session state the CLI keeps under ~/.claude:
 *
 *   ~/.claude/jobs/<id>/state.json   per-session state (name, detail, output, PR links, ...)
 *   ~/.claude/jobs/<id>/order        manual sort position (Shift+Up/Down in the TUI)
 *   ~/.claude/jobs/pins.json         array of pinned session ids (Ctrl+T in the TUI)
 *   ~/.claude/projects/<slug>/*.jsonl transcripts (used for peek fallback and /resume picker)
 *   ~/.claude/sessions/<pid>.json    registry of running sessions (Claude app sessions, see appSessions.js)
 *
 * All CLI calls use execFile/spawn with argument arrays - never a shell - so prompts and
 * session ids are passed verbatim without any injection surface.
 */
import { execFile } from 'child_process';
import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import { EventEmitter } from 'events';
import { spawnHeldPty } from './heldPty.js';
import { getConfig } from './configService.js';
import { readBridgeEntry, appSessionUrl, fetchAppSessionInfo } from './appSessions.js';
import {
  listOmpSessions,
  findOmpSessionFile,
  readOmpTranscriptTail,
  stopOmpSession,
  removeOmpSession,
  ompSessionsDir,
  OMP_SESSION_ID_RE,
  readTurnState,
  readProseQuestion,
} from './ompSessions.js';
import { QUESTION_MAX_CHARS } from './proseQuestion.js';
import { getAllPtySessions, killPanePtys, ptyEvents, PTY_ACTIVE_MS } from './ptyService.js';
import { settingsService } from './settingsService.js';
import { paneIdOf } from '../../config/ptyEnv.js';
import { withResumablePanes, forgetSession } from './paneResume.js';
import { withFreshToken, pruneTokenSettings } from './sessionToken.js';
import { orchestratorDir, isOrchestratorSession } from './orchestratorService.js';
import { chatsDir, ensureChatsDir } from './orkumoChats.js';
import { agentWatchSources, createRefreshScheduler, watchSources } from './agentRefresh.js';

/**
 * When the API runs inside Docker the `claude` binary on the host cannot be
 * executed directly (it's a Mach-O arm64 binary and the container is Linux).
 * We delegate every non-interactive CLI call to the PTY-Host running on the
 * host machine via HTTP. PTY_HOST_HTTP_URL is set in docker-compose.yml.
 *
 * In a non-Docker setup (bare `node server/index.js`) PTY_HOST_HTTP_URL is
 * unset and we fall back to the previous local-exec behaviour.
 */
const PTY_HOST_HTTP_URL = process.env.PTY_HOST_HTTP_URL || '';
const PTY_HOST_HTTP_TOKEN = process.env.PTY_HOST_HTTP_TOKEN || '';

/**
 * Run a command on the host via the PTY-Host HTTP endpoint. Falls back to a
 * local execFile when PTY_HOST_HTTP_URL is not configured.
 *
 * @param {string} command - binary name (e.g. "claude") or absolute path
 * @param {string[]} args
 * @param {{cwd?: string, timeout?: number, env?: object, input?: string}} options `input` is
 *   written to the child's stdin, which is then closed (without it stdin stays as before)
 */
export async function runOnHost(command, args, options = {}) {
  if (!PTY_HOST_HTTP_URL) {
    return runLocal(command, args, options);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), options.timeout ?? CLI_TIMEOUT);
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (PTY_HOST_HTTP_TOKEN) {
      headers['X-Pty-Host-Token'] = `Bearer ${PTY_HOST_HTTP_TOKEN}`;
    }
    const res = await fetch(`${PTY_HOST_HTTP_URL.replace(/\/$/, '')}/exec`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        command,
        args,
        cwd: options.cwd,
        timeout: options.timeout ?? CLI_TIMEOUT,
        env: options.env,
        input: options.input,
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`PTY-Host /exec ${res.status}: ${text}`);
    }
    const body = await res.json();
    return {
      code: typeof body.code === 'number' ? body.code : 1,
      stdout: String(body.stdout || ''),
      stderr: String(body.stderr || ''),
    };
  } catch (err) {
    if (err.name === 'AbortError') {
      return { code: 124, stdout: '', stderr: '\n(timed out)' };
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Local fallback for running a command directly. Used when the API is started
 * outside Docker (bare `node server/index.js`).
 */
function runLocal(command, args, options = {}) {
  return new Promise((resolve) => {
    const child = execFile(
      command,
      args,
      {
        cwd: options.cwd,
        timeout: options.timeout ?? CLI_TIMEOUT,
        maxBuffer: 8 * 1024 * 1024,
        // background jobs must not inherit the app's data folder (see config/ptyEnv.js)
        env: { ...process.env, DEVORBIT_DATA_PATH: undefined, ...(options.env || {}) },
      },
      (error, stdout, stderr) => {
        resolve({
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          stdout: String(stdout || ''),
          // a missing binary (ENOENT) has no stderr; its message says why nothing ran
          stderr:
            (String(stderr || '') || (error?.code === 'ENOENT' ? error.message : '')) +
            (error && error.killed ? '\n(timed out)' : ''),
        });
      }
    );
    if (options.input !== undefined && child.stdin) {
      // a child that exits without reading stdin makes the write fail with EPIPE; its exit code tells
      child.stdin.on('error', () => {});
      child.stdin.end(options.input);
    }
  });
}

export const agentEvents = new EventEmitter();

const CLAUDE_HOME = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const JOBS_DIR = path.join(CLAUDE_HOME, 'jobs');
const PINS_FILE = path.join(JOBS_DIR, 'pins.json');
const PROJECTS_DIR = path.join(CLAUDE_HOME, 'projects');
const USER_SETTINGS_FILE = path.join(CLAUDE_HOME, 'settings.json');
const SESSIONS_DIR = path.join(CLAUDE_HOME, 'sessions');

/** Short session id as printed by `claude --bg` (also used for route validation). */
export const SHORT_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/i;

// Cloud session targets for `claude --cloud <id|url>`. Mirrors utils/cloudSession.ts - keep in sync.
const CLOUD_ID_RE =
  /^(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|session_[A-Za-z0-9]{8,64})$/;

/** CLI args for a cloud session: `--cloud <id>`, or `--teleport` (picker) without a target. */
export function buildCloudArgs(target) {
  if (!target) return ['--teleport'];
  const raw = String(target).trim();
  let id = CLOUD_ID_RE.test(raw) ? raw : null;
  if (!id) {
    try {
      const url = new URL(raw);
      const match = url.pathname.match(/^\/code\/([^/]+)\/?$/);
      if (
        url.protocol === 'https:' &&
        url.hostname === 'claude.ai' &&
        !url.username &&
        !url.password &&
        match &&
        CLOUD_ID_RE.test(match[1])
      ) {
        id = match[1];
      }
    } catch {
      // not a URL
    }
  }
  if (!id) {
    const error = new Error('Expected a cloud session ID or a https://claude.ai/code/… URL');
    error.status = 400;
    throw error;
  }
  return ['--cloud', id];
}

/**
 * Dispatch options that widen what a background session may do on this machine.
 * They are only forwarded to the CLI when the server was started with
 * DEVORBIT_AGENTS_ALLOW_UNSAFE_FLAGS=true - never on the say-so of a client request.
 */
export const UNSAFE_DISPATCH_FLAGS = [
  'skipPermissions',
  'allowSkipPermissions',
  'settings',
  'mcpConfigs',
  'pluginDirs',
];

/**
 * Role profiles: a fixed, server-known set of flags (no client-supplied paths, so no unsafe opt-in).
 * `worker` (orkumo start): ~/.claude/profiles/worker.json (load list: plugins, hooks, hidden tools)
 * plus worker.mcp.json under strict MCP (fetch and playwright only). Both files are the profile;
 * Orkumo only names them, so the profile does not live in Orkumo.
 */
const WORKER_MCP_CONFIG = path.join(CLAUDE_HOME, 'profiles', 'worker.mcp.json');
/**
 * `orchestrator` (New agent "Orchestrator", `orkumo start --orchestrator`):
 * ~/.claude/profiles/orchestrator.json turns Remote Control on, so the session shows up in the
 * Claude app although ~/.claude/settings.json turns it off for all others, and keeps the fixed
 * prompt load small (no Workflow/ScheduleWakeup tools, fewer connectors, a short skill listing).
 * The CLI stores the flag in the job's respawnFlags: respawn and resume keep it.
 */
export const ORCHESTRATOR_SETTINGS = path.join(CLAUDE_HOME, 'profiles', 'orchestrator.json');
/** What `--orchestrator` passed before the profile file; respawn and resume swap in the file */
export const LEGACY_ORCHESTRATOR_SETTINGS = JSON.stringify({ remoteControlAtStartup: true });
export const DISPATCH_PROFILES = {
  orchestrator: () => ['--settings', ORCHESTRATOR_SETTINGS],
  worker: () => [
    '--settings',
    path.join(CLAUDE_HOME, 'profiles', 'worker.json'),
    '--strict-mcp-config',
    '--mcp-config',
    WORKER_MCP_CONFIG,
  ],
};

/** Flags a session was started with that `--resume` must repeat, or the profile is lost */
const RESUME_CARRY_FLAGS = new Set(['--settings', '--mcp-config']);
export function resumeProfileArgs(respawnFlags = []) {
  const args = [];
  for (let i = 0; i < respawnFlags.length; i++) {
    const flag = respawnFlags[i];
    if (flag === '--strict-mcp-config') args.push(flag);
    else if (RESUME_CARRY_FLAGS.has(flag) && typeof respawnFlags[i + 1] === 'string') {
      args.push(flag, respawnFlags[++i]);
    }
  }
  return args;
}

/**
 * Respawn flags of an orchestrator, or null when nothing changes: a session started with the
 * legacy inline settings gets the profile file instead; a session marked as orchestrator
 * (`agentView.orchestrators`) that was started without `--settings` gets it added. A session
 * with a `--settings` of its own stays as it is (a second one would clash).
 */
function orchestratorRespawnFlags(session, respawnFlags = []) {
  const at = respawnFlags.indexOf('--settings');
  if (at !== -1 && respawnFlags[at + 1] === LEGACY_ORCHESTRATOR_SETTINGS) {
    const flags = [...respawnFlags];
    flags[at + 1] = ORCHESTRATOR_SETTINGS;
    return flags;
  }
  const { orchestrators } = settingsService.getAgentViewSettings();
  if (at !== -1 || !isOrchestratorSession(session, orchestrators)) return null;
  return [...respawnFlags, '--settings', ORCHESTRATOR_SETTINGS];
}

/**
 * Extra PTY args for `claude --resume <id>` or `--session-id <id>` (the home orchestrator, marked
 * before it starts) in a pane: a marked orchestrator gets `--remote-control <role|orchestrator>`
 * and the orchestrator profile (interactive sessions keep no flags of their own); flags already on
 * the command line are not repeated.
 */
export function interactiveOrchestratorArgs(args, { orchestrators = [], orchestratorRoles = {} }) {
  const at = args.findIndex((arg) => arg === '--resume' || arg === '--session-id');
  const sessionId = at === -1 ? null : args[at + 1];
  if (!sessionId || !orchestrators.includes(sessionId)) return [];
  return [
    ...(args.includes('--remote-control')
      ? []
      : ['--remote-control', orchestratorRoles[sessionId] || 'orchestrator']),
    ...(args.includes('--settings') ? [] : ['--settings', ORCHESTRATOR_SETTINGS]),
  ];
}

export function isUnsafeFlagsAllowed() {
  return process.env.DEVORBIT_AGENTS_ALLOW_UNSAFE_FLAGS === 'true';
}
const MIN_PROMPT_LENGTH = 4;
const CLI_TIMEOUT = 60000;
/**
 * Agents list refresh (agentRefresh.js): a store change refreshes after 300 ms, at most every 2.5 s
 * (the former fixed poll interval, now only while changes keep coming); a reconcile 60 s after the
 * last refresh catches what no file shows (a process that died without cleaning up).
 */
const REFRESH_TIMING = { debounceMs: 300, minGapMs: 2500, reconcileMs: 60_000 };
/**
 * The omp-only refresh (omp store changes, an agent pane's output starting or stopping): no
 * `claude` run, only ps + lsof and the changed session tails, so it may run more often; the full
 * refresh's reconcile covers it.
 */
const OMP_REFRESH_TIMING = { debounceMs: 300, minGapMs: 1500, reconcileMs: Infinity };
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[a-zA-Z]/g;

// ---------------------------------------------------------------------------
// CLI resolution
// ---------------------------------------------------------------------------

let cachedClaudeBin = null;

/**
 * Locate the Claude Code binary. Mirrors ptyService.detectClaudeCLI but synchronous.
 * @returns {string|null}
 */
export function resolveClaudeBinary() {
  // When delegating to the PTY-Host on the host machine the binary does not
  // need to exist inside this container - the host has its own PATH lookup.
  if (PTY_HOST_HTTP_URL) {
    return cachedClaudeBin || (cachedClaudeBin = 'claude (via PTY-Host)');
  }
  if (cachedClaudeBin && fs.existsSync(cachedClaudeBin)) return cachedClaudeBin;
  const home = os.homedir();
  const candidates = [
    process.env.CLAUDE_CLI_PATH,
    `${home}/.bun/bin/claude`,
    `${home}/.claude/local/claude`,
    `${home}/.local/bin/claude`,
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    '/usr/bin/claude',
  ].filter(Boolean);
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    candidates.push(path.join(dir, 'claude'));
  }
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      cachedClaudeBin = candidate;
      return candidate;
    } catch {
      // try next
    }
  }
  return null;
}

/**
 * Run the claude CLI with an argument array.
 *
 * When the API runs in Docker (PTY_HOST_HTTP_URL is set) the call is delegated
 * to the PTY-Host HTTP endpoint so the macOS-native `claude` binary on the
 * host machine is used. Otherwise the binary is resolved locally and invoked
 * with execFile as before.
 *
 * @param {string[]} args
 * @param {{cwd?: string, timeout?: number, env?: object}} options
 * @returns {Promise<{code: number, stdout: string, stderr: string}>}
 */
export function runClaude(args, options = {}) {
  const env = { FORCE_HYPERLINK: '0', NO_COLOR: '1', ...(options.env || {}) };

  if (PTY_HOST_HTTP_URL) {
    const cwd = options.cwd && fs.existsSync(options.cwd) ? options.cwd : null;
    return runOnHost('claude', args, { ...options, cwd, env });
  }

  const bin = resolveClaudeBinary();
  if (!bin) {
    return Promise.reject(
      new Error(
        'Claude Code CLI not found. Install it with: npm install -g @anthropic-ai/claude-code'
      )
    );
  }
  const cwd = options.cwd && fs.existsSync(options.cwd) ? options.cwd : os.homedir();
  return runLocal(bin, args, { ...options, cwd, env });
}

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

/**
 * Build the argument list for `claude --bg ...` from dispatch options.
 * @param {object} opts
 * @returns {string[]}
 */
export function buildDispatchArgs(opts = {}) {
  const args = ['--bg'];
  const pushRepeat = (flag, values) => {
    for (const value of Array.isArray(values) ? values : values ? [values] : []) {
      if (typeof value === 'string' && value.trim()) args.push(flag, value.trim());
    }
  };

  if (opts.resume) args.push('--resume', String(opts.resume));
  if (opts.name) args.push('--name', String(opts.name));
  if (opts.agent) args.push('--agent', String(opts.agent));
  if (opts.model) args.push('--model', String(opts.model));
  if (opts.fallbackModel) args.push('--fallback-model', String(opts.fallbackModel));
  if (opts.effort) args.push('--effort', String(opts.effort));
  if (opts.permissionMode) args.push('--permission-mode', String(opts.permissionMode));
  if (opts.skipPermissions) args.push('--dangerously-skip-permissions');
  if (opts.allowSkipPermissions) args.push('--allow-dangerously-skip-permissions');
  if (opts.restricted) args.push('--restricted');
  if (opts.settings) args.push('--settings', String(opts.settings));
  pushRepeat('--add-dir', opts.addDirs);
  pushRepeat('--plugin-dir', opts.pluginDirs);
  pushRepeat('--mcp-config', opts.mcpConfigs);
  if (opts.strictMcpConfig) args.push('--strict-mcp-config');
  if (opts.profile) {
    if (opts.settings) throw new Error('A profile sets --settings itself: drop settings');
    const profile = DISPATCH_PROFILES[opts.profile];
    if (!profile) throw new Error(`Unknown profile: ${opts.profile}`);
    args.push(...profile());
  }

  if (opts.exec) {
    args.push('--exec', String(opts.exec));
  } else if (opts.prompt) {
    // --mcp-config, --add-dir and --plugin-dir take several values and would swallow the prompt
    args.push('--', String(opts.prompt));
  }
  return args;
}

/**
 * Parse the output of `claude --bg` to find the new session id.
 *   backgrounded · a5df1c0f · hello-agent
 * @param {string} output
 * @returns {{id: string|null, name: string|null, alreadyRunning: boolean}}
 */
export function parseDispatchOutput(output) {
  const text = String(output || '');
  const line = text.match(/backgrounded\s*[·:-]\s*([a-z0-9-]+)\s*(?:[·:-]\s*(.*))?/i);
  if (line) {
    return {
      id: line[1],
      name: (line[2] || '').trim() || null,
      alreadyRunning: /already running|copy/i.test(text),
    };
  }
  const attach = text.match(/claude attach\s+([a-z0-9-]+)/i);
  return {
    id: attach ? attach[1] : null,
    name: null,
    alreadyRunning: /already running|copy/i.test(text),
  };
}

/**
 * Parse `claude rm` refusal output for the force flags it suggests.
 * @param {string} output
 */
export function parseRemoveHints(output) {
  const text = String(output || '');
  const discard = text.match(/--discard-unpushed\s+(\S+)/);
  const force = text.match(/--force-remove-worktree\s+(\S+)/);
  return {
    discardUnpushed: discard ? discard[1] : null,
    forceRemoveWorktree: force ? force[1] : null,
  };
}

/**
 * Parse `claude daemon status` output into a small structure.
 * @param {string} output
 */
export function parseDaemonStatus(output) {
  const text = String(output || '');
  const firstLine = text.split('\n').find((l) => l.trim()) || '';
  const running = !/not running/i.test(firstLine);
  const pid = text.match(/pid[:\s]+(\d+)/i);
  const version = text.match(/version[:\s]+([\d.]+)/i);
  const workers = text.match(/(\d+)\s+(?:bg\s+)?workers?/i) || text.match(/workers?:\s*(\d+)/i);
  const mismatch = /different version|update needed|newer|older/i.test(text);
  return {
    running,
    pid: pid ? Number(pid[1]) : null,
    version: version ? version[1] : null,
    workers: workers ? Number(workers[1]) : null,
    versionMismatch: mismatch,
    raw: text.trim(),
  };
}

/** The text of a Claude Code user record's content (string or text blocks) */
const userText = (content) =>
  (typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((b) => (b?.type === 'text' ? b.text : '')).join('\n')
      : ''
  ).trimStart();

/**
 * The output of a built-in command (`/clear`, `/model <name>`): the command ran in the CLI and
 * finished, no turn runs after it. `/clear` starts a new transcript with only this as its signal;
 * a command that does start a turn (`/goal`) writes its prompt after the output.
 */
const isLocalCommandOutput = (record) =>
  record.type === 'system'
    ? record.subtype === 'local_command'
    : record.type === 'user' &&
      /^<local-command-(?:stdout|stderr)\b/.test(userText(record.message?.content));

/**
 * What one Claude Code transcript record says about the turn: 'working' (it runs), 'idle' (it
 * ended) or null (bookkeeping, queue entries, monitor events). A turn starts with any user record
 * (prompt, hand-back, task notification, tool result) and ends with the stop hooks
 * (`stop_hook_summary`, short turns write no `turn_duration`), a final assistant message or the
 * output of a built-in command.
 */
export function claudeTurnSignal(record) {
  if (!record || record.isSidechain) return null;
  if (isLocalCommandOutput(record)) return 'idle';
  if (record.type === 'system')
    return record.subtype === 'turn_duration' || record.subtype === 'stop_hook_summary'
      ? 'idle'
      : null;
  if (record.type === 'assistant') {
    const stop = record.message?.stop_reason;
    return !stop || stop === 'tool_use' ? 'working' : 'idle';
  }
  if (record.type !== 'user' || record.isCompactSummary) return null;
  const text = userText(record.message?.content);
  if (text.startsWith('[Request interrupted by user')) return 'idle';
  if (!text.startsWith('<')) return 'working';
  if (/^<(task-notification|agent-message)\b/.test(text)) return 'working';
  // a skill or a command with text runs a turn; `/model`, its stdout and `!` shells do not
  if (text.startsWith('<command-message>') || /<command-args>(?!\s*<\/command-args>)/.test(text))
    return 'working';
  // harness bookkeeping around a built-in command or a `!` shell runs outside a turn; any other
  // text is the user's own prompt, whatever markup it opens with
  return /^<(?:local-command-caveat|bash-(?:input|stdout|stderr)|command-name)\b/.test(text)
    ? null
    : 'working';
}

/**
 * What one Claude Code record says about the final answer of a turn (`readProseQuestion`): `null` for
 * records that say nothing about it (bookkeeping, hooks, the stop hooks and duration that close a
 * turn), `{ id, content }` for a record of the assistant message that ended the turn with `end_turn`
 * (one message spans several records, they share its `id`), `false` for anything else (a prompt, a
 * tool call or its result, an interrupt, an answer cut off): the turn has no final answer.
 */
export function claudeFinalAnswer(record) {
  if (!record || record.isSidechain) return null;
  if (record.type === 'assistant') {
    const message = record.message;
    return message?.stop_reason === 'end_turn'
      ? { id: message.id ?? null, content: message.content }
      : false;
  }
  // a built-in command's output (`/model`) ends no answer: the question before it still stands
  if (isLocalCommandOutput(record)) return null;
  const signal = claudeTurnSignal(record);
  return signal === null || (signal === 'idle' && record.type === 'system') ? null : false;
}

/**
 * The transcript a job writes now: the path its job file recorded when it still exists, else the
 * project transcript of one of its sessions (newest id first); null when none is there. Turn and
 * question detection read the same file
 */
async function activeTranscript(recorded, cwd, sessionIds) {
  const candidates = [recorded, ...sessionIds.map((id) => claudeTranscript(cwd, id))];
  for (const file of candidates) if (file && (await fsp.stat(file).catch(() => null))) return file;
  return null;
}

/** 'working' | 'idle' | null from the end of a Claude transcript (null: unknown or unreadable) */
async function claudeTurn(file) {
  if (!file) return null;
  const stat = await fsp.stat(file).catch(() => null);
  if (!stat) return null;
  return readTurnState(file, stat.size, stat.mtimeMs, claudeTurnSignal).catch(() => null);
}

/** The question the final answer of a Claude transcript ends with; null when it asks none or is unreadable */
async function claudeProseQuestion(file) {
  const stat = file ? await fsp.stat(file).catch(() => null) : null;
  if (!stat) return null;
  return readProseQuestion(file, stat.size, stat.mtimeMs, claudeFinalAnswer).catch(() => null);
}

/**
 * Whether a session the CLI reports as `working` really runs a turn right now.
 * The job file's `done` (e.g. after `/goal clear`) beats a stale CLI `working`; a job asking
 * (`blocked`) waits for an answer even while a tool call that asked is open. `tempo`/`status` also stay active while
 * the session's own background tasks run after its turn ended, so an ended turn in the
 * transcript (`session.turn`) vetoes them; they stay the liveness signal otherwise.
 */
export function isTurnActive(session, jobState) {
  if (jobState === 'done' || jobState === 'blocked' || session.status === 'idle') return false;
  if (session.turn === 'idle') return false;
  return session.tempo ? session.tempo === 'active' : session.status === 'busy';
}

/**
 * A Claude terminal session's display state: its session file's `status` (busy / idle / waiting,
 * `waitingFor` while a dialog waits), and the Orkumo pane running it printing (`paneActive`).
 * The rail still groups it by `kind`.
 */
function interactiveDisplayState(session, paneActive = false) {
  if (session.status === 'waiting' || session.waitingFor) return 'needs-input';
  // the transcript tells the turn first: an ended one is no work, however the pane prints (the TUI
  // redraws). Pane output only counts while the transcript cannot tell
  const turnKnown = session.turn === 'idle' || session.turn === 'working';
  return (session.status === 'busy' && session.turn !== 'idle') || (paneActive && !turnKnown)
    ? 'working'
    : 'interactive';
}

/** States a question in the last answer takes over from: the turn ended, nothing runs, fails or loops */
const PROSE_TAKES_OVER = new Set(['idle', 'completed', 'waiting', 'interactive']);

/** `state`, or needs-input when the row's last answer ended on a question (`question.source: 'prose'`) */
const askedState = (session, state) =>
  session?.question?.source === 'prose' && PROSE_TAKES_OVER.has(state) ? 'needs-input' : state;

/**
 * Derive the display state used by the agent view from a session record. A question the last answer
 * ended on makes a row whose turn ended wait for the user; `working`, `failed`, `stopped` and `loop`
 * keep their state.
 * @param {object} session
 * @param {string|null} [jobState] `state` from the job's state.json, when it differs from the CLI
 * @returns {'working'|'waiting'|'needs-input'|'idle'|'completed'|'failed'|'stopped'|'loop'|'interactive'}
 */
export function deriveDisplayState(session, jobState = null) {
  return askedState(session, sessionDisplayState(session, jobState));
}

function sessionDisplayState(session, jobState) {
  if (!session) return 'idle';
  if (session.kind === 'interactive') return interactiveDisplayState(session);
  // A Claude app session: the local process knows busy/idle, claude.ai whether it waits for an answer
  if (session.kind === 'app') {
    if (session.status === 'busy') return 'working';
    return session.waitingFor || session.app?.statusCategory === 'need_input'
      ? 'needs-input'
      : 'idle';
  }
  if (session.loop && session.state === 'working' && session.tempo === 'idle') return 'loop';
  switch (session.state) {
    case 'working':
      // The CLI keeps `working` while a /goal is active, even with no turn running (#194)
      if (isTurnActive(session, jobState)) return 'working';
      if (jobState === 'blocked') return 'needs-input';
      return session.inFlight?.tasks > 0 ? 'waiting' : 'idle';
    case 'blocked':
      return 'needs-input';
    case 'failed':
      return 'failed';
    case 'stopped':
      return 'stopped';
    case 'done':
      // a reply to a finished job runs in its still-living process
      if (session.status === 'busy' && session.pid && session.turn !== 'idle') return 'working';
      // its own background shells / agents outlive the finished turn
      if (session.status === 'busy' && session.pid && session.inFlight?.tasks > 0) return 'waiting';
      return session.status === 'idle' || session.pid ? 'idle' : 'completed';
    default:
      return session.status === 'busy' ? 'working' : 'idle';
  }
}

/**
 * Extract PR / MR links from the state.json `children` array.
 */
export function extractPrLinks(children) {
  if (!Array.isArray(children)) return [];
  return children
    .filter(
      (c) =>
        c &&
        typeof c.href === 'string' &&
        /^https:\/\//.test(c.href) &&
        (c.kind === 'pr' || /\/(pull|merge_requests)\/\d+/.test(c.href))
    )
    .map((c) => {
      const gh = c.href.match(/\/pull\/(\d+)/);
      const gl = c.href.match(/\/merge_requests\/(\d+)/);
      return {
        id: c.id || c.href,
        href: c.href,
        title: c.title || null,
        number: gh ? Number(gh[1]) : gl ? Number(gl[1]) : null,
        provider: gl ? 'gitlab' : 'github',
        state: c.state || c.status || null,
      };
    });
}

/**
 * Convert a working directory into the transcript folder slug Claude Code uses.
 * @param {string} cwd
 */
export function projectSlug(cwd) {
  return String(cwd || '').replace(/[^a-zA-Z0-9]/g, '-');
}

/**
 * Pull a readable text out of a transcript message content field.
 */
function contentToText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (!block) return '';
        if (typeof block === 'string') return block;
        if (block.type === 'text') return block.text || '';
        if (block.type === 'tool_use') return `[tool: ${block.name || 'tool'}]`;
        if (block.type === 'tool_result')
          return typeof block.content === 'string' ? block.content : '[tool result]';
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

// ---------------------------------------------------------------------------
// State files
// ---------------------------------------------------------------------------

async function readJson(file, fallback = null) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf-8'));
  } catch {
    return fallback;
  }
}

async function writeJsonAtomic(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2));
  await fsp.rename(tmp, file);
}

function jobDir(id) {
  if (!SHORT_ID_RE.test(id)) throw new Error('Invalid session id');
  return path.join(JOBS_DIR, id);
}

async function readJobState(id) {
  return readJson(path.join(jobDir(id), 'state.json'), null);
}

async function readPins() {
  const pins = await readJson(PINS_FILE, []);
  return new Set(Array.isArray(pins) ? pins.map(String) : []);
}

async function readOrder(id) {
  try {
    const raw = (await fsp.readFile(path.join(jobDir(id), 'order'), 'utf-8')).trim();
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

/**
 * Read the user's ~/.claude/settings.json (model, effort, permission defaults).
 */
export async function readClaudeUserSettings() {
  const settings = (await readJson(USER_SETTINGS_FILE, {})) || {};
  return {
    model: settings.model || null,
    effortLevel: settings.effortLevel || null,
    permissionMode: settings.permissions?.defaultMode || null,
    disableAgentView:
      settings.disableAgentView === true || process.env.CLAUDE_CODE_DISABLE_AGENT_VIEW === '1',
    leftArrowOpensAgents: settings.leftArrowOpensAgents !== false,
    prefersReducedMotion: settings.prefersReducedMotion === true,
    bgIsolation: settings.worktree?.bgIsolation || 'worktree',
  };
}

// ---------------------------------------------------------------------------
// Path allowlisting (same convention as the file routes in server/index.js)
// ---------------------------------------------------------------------------

function forbidden(message) {
  const error = new Error(message);
  error.status = 403;
  return error;
}

/**
 * Configured scan directories - the only places sessions may be started in - plus the
 * orchestrator workspace (orchestratorService.js), whose agents never run in a project, and the
 * chats folder (orkumoChats.js, #19), where chats without a project run.
 */
export function getAllowedDirectories() {
  try {
    const dirs = (getConfig().directories || []).filter(
      (dir) => typeof dir === 'string' && dir.trim()
    );
    // Without projects there is nothing to orchestrate; a chat needs no project
    return [...dirs, ...(dirs.length ? [orchestratorDir()] : []), chatsDir()];
  } catch {
    return [chatsDir()];
  }
}

/**
 * Where a start without a chosen folder goes: home when it is allowed, else the folder of chats
 * without a project. `homeAllowed` tells the client not to offer a start the server would refuse.
 */
export function defaultStart(home = os.homedir()) {
  try {
    assertAllowedPath(home, getAllowedDirectories());
    return { cwd: home, homeAllowed: true };
  } catch {
    return { cwd: ensureChatsDir(), homeAllowed: false };
  }
}

/**
 * Resolve a directory and verify it lies inside one of the allowed directories.
 * Symlinks are resolved on both sides so a link cannot escape the allowlist.
 * @param {string} target
 * @param {string[]} allowedDirs
 * @param {string} label - used in error messages
 * @returns {string} real path of the directory
 */
export function assertAllowedPath(target, allowedDirs, label = 'Directory') {
  if (typeof target !== 'string' || !target.trim() || target.includes('\0')) {
    throw forbidden(`${label} is invalid`);
  }
  let real;
  try {
    real = fs.realpathSync(path.resolve(target));
  } catch {
    const error = new Error(`${label} does not exist: ${target}`);
    error.status = 400;
    throw error;
  }
  if (!fs.statSync(real).isDirectory()) {
    const error = new Error(`${label} is not a directory: ${target}`);
    error.status = 400;
    throw error;
  }
  const allowed = (allowedDirs || []).some((dir) => {
    try {
      const realDir = fs.realpathSync(path.resolve(dir));
      return (
        real === realDir ||
        real.startsWith(realDir.endsWith(path.sep) ? realDir : realDir + path.sep)
      );
    } catch {
      return false;
    }
  });
  if (!allowed) {
    throw forbidden(
      `${label} is outside the configured project directories: ${target}. Add it in the admin panel first.`
    );
  }
  return real;
}

/**
 * Validate dispatch options coming from a client:
 * - cwd and every --add-dir must be inside the allowed directories
 * - unsafe flags (bypass permissions, --settings, --mcp-config, --plugin-dir) need the
 *   server-side opt-in DEVORBIT_AGENTS_ALLOW_UNSAFE_FLAGS=true
 * @param {object} opts
 * @param {{allowedDirs: string[], unsafeAllowed: boolean}} context
 * @returns {object} sanitized options with real paths
 */
export function sanitizeDispatchOptions(opts, context) {
  const allowedDirs = context?.allowedDirs || [];
  const unsafeAllowed = context?.unsafeAllowed === true;
  if (allowedDirs.length === 0) {
    throw forbidden(
      'No project directories are configured. Add one in the admin panel before dispatching sessions.'
    );
  }
  const requested = UNSAFE_DISPATCH_FLAGS.filter((flag) => {
    const value = opts[flag];
    return Array.isArray(value) ? value.length > 0 : Boolean(value);
  });
  if (requested.length > 0 && !unsafeAllowed) {
    throw forbidden(
      `Option(s) ${requested.join(', ')} are disabled on this server. Start it with DEVORBIT_AGENTS_ALLOW_UNSAFE_FLAGS=true to enable them.`
    );
  }
  // "New agent" in ~ opens an interactive PTY instead (claude refuses --bg in an untrusted home)
  const cwd = assertAllowedPath(opts.cwd, allowedDirs, 'Working directory');
  const addDirs = (Array.isArray(opts.addDirs) ? opts.addDirs : [])
    .filter((dir) => typeof dir === 'string' && dir.trim())
    .map((dir) =>
      assertAllowedPath(path.isAbsolute(dir) ? dir : path.join(cwd, dir), allowedDirs, '--add-dir')
    );
  return { ...opts, cwd, addDirs };
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

/**
 * First typed prompt of a transcript head as a one-line title: skips meta records, compaction
 * summaries, tool results and notifications; a slash command keeps its name and arguments.
 */
export function firstPromptTitle(head) {
  for (const line of head.split('\n')) {
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (record?.type !== 'user' || record.isMeta || record.isCompactSummary || !record.message)
      continue;
    const content = record.message.content;
    if (Array.isArray(content) && !content.some((block) => block?.type === 'text')) continue;
    let text = contentToText(content);
    const command = text.match(/<command-name>([^<]*)<\/command-name>/);
    if (command) {
      const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1] ?? '';
      text = `${command[1]} ${args}`;
    }
    if (/^\s*<(task-notification|local-command)/.test(text)) continue;
    text = text.replace(/\s+/g, ' ').trim();
    if (text) return text.length > 120 ? `${text.slice(0, 119)}…` : text;
  }
  return null;
}

// The first prompt never changes: read each transcript head once
const promptTitles = new Map();

async function transcriptTitle(cwd, sessionId) {
  if (!cwd || !sessionId) return null;
  if (promptTitles.has(sessionId)) return promptTitles.get(sessionId);
  const file = path.join(PROJECTS_DIR, projectSlug(cwd), `${sessionId}.jsonl`);
  const title = await readHead(file, 256 * 1024)
    .then(firstPromptTitle)
    .catch(() => null);
  if (title) promptTitles.set(sessionId, title);
  return title;
}

/** Transcript of a Claude session by its working directory and id; null when either is unknown */
const claudeTranscript = (cwd, sessionId) =>
  cwd && sessionId ? path.join(PROJECTS_DIR, projectSlug(cwd), `${sessionId}.jsonl`) : null;

/**
 * What a row that waits asks: its job (`blocked`, `source: 'job'`) or an open dialog (`waitingFor`,
 * `'dialog'`). `texts` are the candidates for the text, the first one with content wins; null when
 * the row does not wait or none of them says anything.
 */
function waitingQuestion(session, texts) {
  if (session.displayState !== 'needs-input') return null;
  const text = texts
    .map((candidate) =>
      typeof candidate === 'string' ? candidate.replace(/\s+/g, ' ').trim() : ''
    )
    .find(Boolean);
  if (!text) return null;
  return {
    text: text.length > QUESTION_MAX_CHARS ? `${text.slice(0, QUESTION_MAX_CHARS - 1)}…` : text,
    source: session.kind === 'background' ? 'job' : 'dialog',
  };
}

/**
 * Sets `question` on a row listed by the CLI: what its job or dialog asks, else the question its last
 * answer ended on, read from the transcript tail (cached, `readProseQuestion`). That question makes a
 * row whose turn ended wait for the user (`askedState`).
 * @param {object} session row, its display state already derived
 * @param {{ texts?: unknown[], file?: string|null }} [options] `texts`: candidates for the text of
 *   what the job or dialog asks; `file`: the session's transcript
 */
async function addQuestion(session, { texts = [], file = null } = {}) {
  session.question = waitingQuestion(session, texts);
  if (session.question || !PROSE_TAKES_OVER.has(session.displayState)) return;
  const prose = await claudeProseQuestion(file);
  if (!prose) return;
  session.question = { text: prose, source: 'prose' };
  session.displayState = askedState(session, session.displayState);
}

/**
 * A session started in the Claude app (iOS, Android, web) and running here via Remote Control:
 * claude.ai's title, origin and turn status instead of the CLI's `claude-<xx>` name. null for
 * every other interactive session.
 */
async function toAppSession(entry) {
  const bridge = await readBridgeEntry(SESSIONS_DIR, entry.pid);
  if (!bridge) return null;
  const info = await fetchAppSessionInfo(bridge.bridgeSessionId, { claudeDir: CLAUDE_HOME });
  const sessionId = entry.sessionId || bridge.sessionId;
  const cwd = entry.cwd || bridge.cwd || '';
  const session = {
    id: `interactive-${entry.pid}`,
    sessionId,
    kind: 'app',
    cwd,
    startedAt: entry.startedAt,
    name: info?.title || (await transcriptTitle(cwd, sessionId)) || entry.name || 'Claude App',
    status: entry.status || null,
    pid: entry.pid,
    state: null,
    waitingFor: entry.waitingFor || null,
    detail: info?.statusDetail || 'started in the Claude app',
    pinned: false,
    order: null,
    links: [],
    app: {
      url: appSessionUrl(bridge.bridgeSessionId),
      origin: info?.origin || null,
      statusCategory: info?.statusCategory || null,
    },
  };
  session.displayState = deriveDisplayState(session);
  await addQuestion(session, {
    texts: [session.waitingFor, info?.statusDetail],
    file: claudeTranscript(cwd, sessionId),
  });
  return session;
}

/**
 * pid → `{ paneId, active }` of the agent panes this server runs (PTY ids are
 * `agent-<pane>-<ts>`), so a harness session started here is matched to the pane that runs it;
 * `active` while the pane's PTY printed within `PTY_ACTIVE_MS`
 */
export function agentPanes(now = Date.now()) {
  const panes = new Map();
  for (const { id, pid, outputAt } of getAllPtySessions()) {
    const paneId = paneIdOf(id);
    if (paneId && pid) {
      panes.set(pid, { paneId, active: !!outputAt && now - outputAt < PTY_ACTIVE_MS });
    }
  }
  return panes;
}

/** Panes whose agent PTY runs now (orchestrator identity follows these, orchestratorService.js) */
export const livePaneIds = () => new Set([...agentPanes().values()].map((pane) => pane.paneId));

/**
 * A Claude terminal row (of an earlier listing, too) with the current pane (activity) of its pid.
 * An app row (remote control, `claude --remote-control` in an Orkumo pane) names its pane too, so
 * attach, stop, orchestrator mark and Handoff + Reset work on it like on a terminal row.
 */
export function withPane(session, panes) {
  if (session.kind === 'app') {
    const pane = session.pid ? panes.get(session.pid) : null;
    return { ...session, paneId: pane?.paneId || null };
  }
  if (session.kind !== 'interactive') return session;
  const pane = session.pid ? panes.get(session.pid) : null;
  return {
    ...session,
    paneId: pane?.paneId || null,
    displayState: askedState(session, interactiveDisplayState(session, pane?.active)),
  };
}

/**
 * List sessions via `claude agents --json` and enrich background sessions with state.json data,
 * plus Oh My Pi sessions from omp's session store (#195), read alongside (not after) the CLI.
 * @param {{cwd?: string, all?: boolean}} options
 * @returns {Promise<object[]>}
 */
export async function listSessions(options = {}) {
  const panes = agentPanes();
  const [claude, omp] = await Promise.all([
    listClaudeSessions(options, panes),
    listScopedOmpSessions(options, panes),
  ]);
  const rows = [...claude, ...omp];
  // the full listing records each pane's session and brings back panes a reboot ended
  return options.cwd ? rows : withResumablePanes(rows, livePaneIds());
}

/** omp rows (never throws), limited to `options.cwd` and below */
async function listScopedOmpSessions(options, panes) {
  const omp = await listOmpSessions({ panes }).catch(() => []);
  const scope = options.cwd ? path.resolve(options.cwd) : null;
  return omp.filter((s) => !scope || s.cwd === scope || s.cwd.startsWith(scope + path.sep));
}

/** Claude Code sessions of `claude agents --json`; `panes` from `agentPanes()` */
async function listClaudeSessions(options, panes) {
  const args = ['agents', '--json'];
  if (options.all !== false) args.push('--all');
  if (options.cwd) args.push('--cwd', options.cwd);

  const result = await runClaude(args, { timeout: 20000 });
  let raw = [];
  if (result.code === 0 || result.stdout.trim().startsWith('[')) {
    try {
      const start = result.stdout.indexOf('[');
      raw = JSON.parse(result.stdout.slice(start));
    } catch (error) {
      throw new Error(`Could not parse \`claude agents --json\` output: ${error.message}`);
    }
  } else {
    throw new Error(result.stderr.trim() || result.stdout.trim() || 'claude agents --json failed');
  }

  const pins = await readPins();
  const sessions = await Promise.all(
    raw.map(async (entry) => {
      if (entry.kind !== 'background' || !entry.id) {
        const appSession = await toAppSession(entry);
        if (appSession) return withPane(appSession, panes);
        const transcript = claudeTranscript(entry.cwd, entry.sessionId);
        // A terminal started in an Orkumo pane: its row names the pane, so the pane finds its session
        const row = withPane(
          {
            id: `interactive-${entry.pid || entry.sessionId || Math.random().toString(36).slice(2)}`,
            sessionId: entry.sessionId || null,
            kind: 'interactive',
            cwd: entry.cwd,
            startedAt: entry.startedAt,
            name: entry.name || path.basename(entry.cwd || '') || 'interactive',
            status: entry.status || null,
            pid: entry.pid || null,
            paneId: null,
            state: null,
            waitingFor: entry.waitingFor || null,
            // busy also covers background tasks after the turn: the transcript tells
            turn: await claudeTurn(transcript),
            detail: entry.status === 'busy' ? 'working in a terminal' : 'interactive session',
            pinned: false,
            order: null,
            links: [],
            displayState: 'interactive',
          },
          panes
        );
        await addQuestion(row, { texts: [row.waitingFor], file: transcript });
        return row;
      }
      const state = (await readJobState(entry.id)) || {};
      const order = await readOrder(entry.id);
      const outputResult =
        state.output && typeof state.output === 'object'
          ? typeof state.output.result === 'string'
            ? state.output.result
            : JSON.stringify(state.output)
          : typeof state.output === 'string'
            ? state.output
            : null;
      // A respawned job writes `resumeSessionId`; resuming the original id forks it (#236)
      const transcripts = [
        ...new Set([state.resumeSessionId, entry.sessionId, state.sessionId].filter(Boolean)),
      ];
      const session = {
        id: entry.id,
        sessionId: transcripts[0] || null,
        sessionIds: transcripts,
        kind: 'background',
        cwd: entry.cwd || state.cwd,
        startedAt: entry.startedAt || (state.createdAt ? Date.parse(state.createdAt) : Date.now()),
        updatedAt: state.updatedAt ? Date.parse(state.updatedAt) : null,
        name: entry.name || state.name || state.intent || entry.id,
        nameSource: state.nameSource || null,
        state: entry.state || state.state || null,
        status: entry.status || null,
        waitingFor: entry.waitingFor || null,
        pid: entry.pid || null,
        detail: state.detail || null,
        tempo: state.tempo || null,
        intent: state.intent || null,
        template: state.template || null,
        agent: state.agent || null,
        result: outputResult,
        suggestedReply: state.suggestedReply || null,
        needsOverlay: state.needsOverlay || null,
        tokens: typeof state.tokens === 'number' ? state.tokens : null,
        inFlight: state.inFlight || null,
        loop: state.routine ? { routine: state.routine } : null,
        respawnFlags: Array.isArray(state.respawnFlags) ? state.respawnFlags : [],
        worktree: state.worktree || state.worktreePath || null,
        transcriptPath: await activeTranscript(
          state.linkScanPath,
          entry.cwd || state.cwd,
          transcripts
        ),
        cliVersion: state.cliVersion || null,
        pinned: pins.has(entry.id),
        order,
        links: extractPrLinks(state.children),
      };
      // only a session the CLI calls busy needs the transcript to tell turn from background tasks
      if (session.status === 'busy' || session.tempo === 'active')
        session.turn = await claudeTurn(session.transcriptPath);
      session.displayState = deriveDisplayState(session, state.state || null);
      await addQuestion(session, {
        texts: [state.needsAsk?.text, state.needs, session.waitingFor, session.detail],
        file: session.transcriptPath,
      });
      return session;
    })
  );
  return sessions;
}

/**
 * Raw JSON as printed by `claude agents --json` (for the "copy JSON" affordance).
 */
export async function rawSessionsJson(options = {}) {
  const args = ['agents', '--json'];
  if (options.all) args.push('--all');
  if (options.cwd) args.push('--cwd', options.cwd);
  const result = await runClaude(args, { timeout: 20000 });
  return result.stdout;
}

export async function findSession(id) {
  const sessions = await listSessions({ all: true });
  return sessions.find((s) => s.id === id) || null;
}

// ---------------------------------------------------------------------------
// Dispatch / control
// ---------------------------------------------------------------------------

/**
 * Dispatch a new background session (`claude --bg ...`).
 * @param {object} opts - see buildDispatchArgs, plus cwd
 */
export async function dispatch(opts = {}, context = {}) {
  const prompt = typeof opts.prompt === 'string' ? opts.prompt.trim() : '';
  const exec = typeof opts.exec === 'string' ? opts.exec.trim() : '';
  // `idle`: "New agent" starts a session without a prompt (`claude --bg` waits for input)
  if (!exec && !opts.resume && !opts.idle && prompt.length < MIN_PROMPT_LENGTH) {
    const error = new Error('Too short');
    error.status = 400;
    throw error;
  }
  // The prompt is a positional CLI argument: a leading "-" would be parsed as a flag and skip the unsafe-flag gate
  if (prompt.startsWith('-')) {
    const error = new Error('Prompt must not start with "-"');
    error.status = 400;
    throw error;
  }
  const safe = sanitizeDispatchOptions(opts, {
    allowedDirs: context.allowedDirs || getAllowedDirectories(),
    unsafeAllowed: context.unsafeAllowed ?? isUnsafeFlagsAllowed(),
  });
  const cwd = safe.cwd;
  // resuming a marked orchestrator (resume picker, `/resume <uuid>`): its role profile, as on reply
  // and respawn
  const { orchestrators } = settingsService.getAgentViewSettings();
  const profile =
    safe.profile ??
    (safe.resume &&
    !safe.settings &&
    isOrchestratorSession({ sessionId: safe.resume }, orchestrators)
      ? 'orchestrator'
      : undefined);
  const args = await withSessionToken(buildDispatchArgs({ ...safe, profile, prompt, exec }));
  const result = await runClaude(args, { cwd, timeout: 90000 });
  const parsed = parseDispatchOutput(`${result.stdout}\n${result.stderr}`);
  if (result.code !== 0 && !parsed.id) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || 'Dispatch failed');
  }
  if (!parsed.id) {
    throw new Error(`Session id not found in CLI output: ${result.stdout.trim()}`);
  }
  triggerRefresh();
  return {
    id: parsed.id,
    name: parsed.name,
    alreadyRunning: parsed.alreadyRunning,
    output: result.stdout.trim(),
  };
}

/**
 * Recent terminal output of a session (`claude logs <id>`), falling back to the transcript
 * when the worker process has exited (the CLI then reports "job not found").
 */
export async function getLogs(id, options = {}) {
  jobDir(id);
  // An Oh My Pi session (#195): its own session file
  if (id.startsWith('omp-') && OMP_SESSION_ID_RE.test(id.slice(4))) {
    const file = await findOmpSessionFile(id.slice(4));
    if (!file) throw new Error('Oh My Pi session not found');
    const entries = await readOmpTranscriptTail(file, options.lines || 40);
    return { source: 'transcript', text: transcriptText(entries), entries, note: null };
  }
  // `claude logs` only knows jobs; a Claude app session's transcript is local
  const appPid = /^interactive-(\d+)$/.exec(id)?.[1];
  if (appPid) {
    const bridge = await readBridgeEntry(SESSIONS_DIR, Number(appPid));
    if (!bridge?.sessionId || !bridge.cwd) throw new Error('Not a Claude app session');
    const file = path.join(PROJECTS_DIR, projectSlug(bridge.cwd), `${bridge.sessionId}.jsonl`);
    const { entries } = fs.existsSync(file)
      ? await readTranscriptTail(file, options.lines || 40)
      : { entries: [] };
    return { source: 'transcript', text: transcriptText(entries), entries, note: null };
  }
  const result = await runClaude(['logs', id], { timeout: 15000 });
  const failed =
    result.code !== 0 ||
    /Couldn't read logs|job not found|unreachable/i.test(result.stdout + result.stderr);
  if (!failed && result.stdout.trim()) {
    return { source: 'logs', text: result.stdout, entries: [] };
  }
  const transcript = await getTranscriptTail(id, options.lines || 40);
  return {
    source: 'transcript',
    text: transcriptText(transcript.entries),
    entries: transcript.entries,
    note: (result.stdout + result.stderr).trim() || null,
  };
}

const transcriptText = (entries) =>
  entries.map((e) => `${e.role === 'user' ? '❯' : '●'} ${e.text}`).join('\n\n');

/**
 * Last N user/assistant messages from a session transcript.
 */
export async function getTranscriptTail(id, limit = 40, options) {
  const state = (await readJobState(id)) || {};
  let file = state.linkScanPath;
  if (!file || !fs.existsSync(file)) {
    if (state.sessionId && state.cwd) {
      const candidate = path.join(PROJECTS_DIR, projectSlug(state.cwd), `${state.sessionId}.jsonl`);
      if (fs.existsSync(candidate)) file = candidate;
    }
  }
  if (!file) return { entries: [] };
  return readTranscriptTail(file, limit, options);
}

/**
 * Last `limit` user/assistant messages of a Claude transcript file (also the orchestrator's `show`),
 * each cut to `maxChars`
 */
export async function readTranscriptTail(file, limit, { maxChars = 4000 } = {}) {
  const stat = await fsp.stat(file);
  const readSize = Math.min(stat.size, 512 * 1024);
  const handle = await fsp.open(file, 'r');
  try {
    const buffer = Buffer.alloc(readSize);
    await handle.read(buffer, 0, readSize, stat.size - readSize);
    const lines = buffer.toString('utf-8').split('\n');
    if (readSize < stat.size) lines.shift(); // drop partial first line
    const entries = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      if ((record.type === 'user' || record.type === 'assistant') && record.message) {
        const text = contentToText(record.message.content).trim();
        if (!text) continue;
        entries.push({
          role: record.type,
          text: text.slice(0, maxChars),
          timestamp: record.timestamp || null,
        });
      }
    }
    return { entries: entries.slice(-limit) };
  } finally {
    await handle.close();
  }
}

export async function stopSession(id) {
  jobDir(id);
  if (id.startsWith('omp-') && OMP_SESSION_ID_RE.test(id.slice(4))) {
    // before the process ends: an open pane asks on its exit whether the agent was stopped
    const undo = forgetSession(id);
    const { stopped } = await stopOmpSession(id.slice(4)).catch((error) => {
      undo();
      throw error;
    });
    triggerRefresh();
    return { output: stopped ? `omp (PID ${stopped}) stopped` : 'Not running' };
  }
  // an open view (`claude attach`) ends first, told that it was on purpose: attaching again starts the job
  killPanePtys(id);
  const result = await runClaude(['stop', id], { timeout: 20000 });
  if (result.code !== 0)
    throw new Error(result.stderr.trim() || result.stdout.trim() || 'Stop failed');
  forgetSession(id);
  triggerRefresh();
  return { output: result.stdout.trim() };
}

/**
 * Writes the orchestrator profile into a job's respawnFlags: `claude respawn` starts the job with them (tried on a real job).
 * Returns an undo for a respawn that failed: the job runs on with the token it was started with.
 */
async function migrateRespawnFlags(id) {
  const file = path.join(jobDir(id), 'state.json');
  const state = await readJson(file, null);
  if (!state) return;
  const before = state.respawnFlags ?? [];
  const flags = await withSessionToken(
    orchestratorRespawnFlags({ id, sessionId: state.sessionId }, before) ?? before
  );
  if (flags === before) return;
  await writeJsonAtomic(file, { ...state, respawnFlags: flags });
  return async () => {
    const now = await readJson(file, null);
    if (now) await writeJsonAtomic(file, { ...now, respawnFlags: before });
  };
}

/** `args` of a start: an orchestrator gets a new session token (sessionToken.js) */
async function withSessionToken(args) {
  const next = withFreshToken(args, ORCHESTRATOR_SETTINGS);
  if (next !== args) {
    const states = (await jobIds()).map((id) =>
      readJson(path.join(jobDir(id), 'state.json'), null)
    );
    pruneTokenSettings((await Promise.all(states)).map((s) => s?.respawnFlags ?? []));
  }
  return next;
}

async function jobIds() {
  try {
    return (await fsp.readdir(JOBS_DIR, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && SHORT_ID_RE.test(entry.name))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

export async function respawnSession(id) {
  const undo = [];
  for (const job of id === '--all' ? await jobIds() : [id])
    undo.push(await migrateRespawnFlags(job));
  const args = id === '--all' ? ['respawn', '--all'] : ['respawn', id];
  const result = await runClaude(args, { timeout: 30000 });
  if (result.code !== 0) {
    for (const restore of undo) await restore?.();
    throw new Error(result.stderr.trim() || result.stdout.trim() || 'Respawn failed');
  }
  triggerRefresh();
  return { output: result.stdout.trim() };
}

/**
 * Delete a session (`claude rm`). Returns hints when the CLI refuses (unpushed commits etc.).
 * An Oh My Pi session (#195) is deleted from omp's session store, its process ended first.
 */
export async function removeSession(id, options = {}) {
  jobDir(id);
  if (id.startsWith('omp-') && OMP_SESSION_ID_RE.test(id.slice(4))) {
    const { stopped } = await removeOmpSession(id.slice(4));
    forgetSession(id);
    triggerRefresh();
    return {
      removed: true,
      message: stopped ? `omp (PID ${stopped}) stopped, deleted` : 'Deleted',
    };
  }
  const args = ['rm', id];
  if (options.discardUnpushed) args.push('--discard-unpushed', String(options.discardUnpushed));
  if (options.forceRemoveWorktree)
    args.push('--force-remove-worktree', String(options.forceRemoveWorktree));
  const result = await runClaude(args, { timeout: 30000 });
  const combined = `${result.stdout}\n${result.stderr}`.trim();
  if (result.code !== 0) {
    return {
      removed: false,
      message: combined || 'Delete refused',
      hints: parseRemoveHints(combined),
    };
  }
  forgetSession(id);
  triggerRefresh();
  return { removed: true, message: combined };
}

export async function renameSession(id, name) {
  const file = path.join(jobDir(id), 'state.json');
  const state = await readJson(file, null);
  if (!state) throw new Error('Session state not found');
  state.name = String(name).trim();
  state.nameSource = 'user';
  state.updatedAt = new Date().toISOString();
  await writeJsonAtomic(file, state);
  triggerRefresh();
  return { id, name: state.name };
}

export async function setPinned(id, pinned) {
  jobDir(id);
  const pins = await readPins();
  if (pinned) pins.add(id);
  else pins.delete(id);
  await writeJsonAtomic(PINS_FILE, [...pins]);
  triggerRefresh();
  return { id, pinned: !!pinned };
}

/**
 * Persist a manual order. Writes the numeric position into each job's `order` file.
 * @param {string[]} ids
 */
export async function reorderSessions(ids) {
  let index = 0;
  for (const id of ids) {
    try {
      const dir = jobDir(id);
      if (fs.existsSync(dir)) {
        await fsp.writeFile(path.join(dir, 'order'), String(index));
        index += 1;
      }
    } catch {
      // skip invalid ids
    }
  }
  triggerRefresh();
  return { ids };
}

/**
 * Send a reply to a session without attaching to it in the UI.
 * Uses a hidden PTY running `claude attach <id>` so that permission answers, numbered
 * choices and `!` shell commands reach the session exactly like keystrokes would. The text
 * reaches the session as keystrokes: a running turn absorbs it (Claude `absorbed_mid_turn`) or
 * steers it into the turn (omp `steering`), so it is not read at the end of the turn
 * (research §5.2b). A message that shall come as its own turn goes through the delivery queue
 * (`server/services/deliveryQueue.js`), which holds it back until the running turn ended.
 * `claude --resume <sessionId> --bg <text>` only for a session without a live process: on a
 * running one it starts a second, parallel job.
 */
export async function replySession(id, text, options = {}) {
  const session = await findSession(id);
  if (!session) throw new Error('Session not found');
  const message = String(text ?? '');
  if (!message.trim()) throw new Error('Reply is empty');

  const live = !!session.pid;
  if (options.mode === 'resume' && live) {
    const error = new Error('Session is running: --resume would start a second job next to it');
    error.status = 409;
    throw error;
  }
  if (options.mode !== 'resume') {
    try {
      await replyViaAttach(id, session.cwd, message);
      triggerRefresh();
      const queued = session.status === 'busy';
      return { delivered: !queued, queued, mode: 'attach' };
    } catch (error) {
      if (live) {
        error.message = `Reply not delivered (session is running, no --resume): ${error.message}`;
        throw error;
      }
      if (options.mode === 'attach') throw error;
      console.warn(`[Agents] PTY reply failed for ${id}, falling back to --resume:`, error.message);
    }
  }
  if (!session.sessionId) throw new Error('Session has no resumable id');
  const resumeArgs = [
    '--resume',
    session.sessionId,
    '--bg',
    ...resumeProfileArgs(
      orchestratorRespawnFlags(session, session.respawnFlags) ?? session.respawnFlags
    ),
    '--',
    message,
  ];
  const result = await runClaude(await withSessionToken(resumeArgs), {
    cwd: session.cwd,
    timeout: 90000,
  });
  if (result.code !== 0)
    throw new Error(result.stderr.trim() || result.stdout.trim() || 'Reply failed');
  triggerRefresh();
  return { delivered: true, mode: 'resume', output: result.stdout.trim() };
}

/** Enter through `claude attach`: submits what stands in the job's prompt (a typed text whose Enter got lost) */
export async function submitPromptViaAttach(id) {
  const session = await findSession(id);
  if (!session) throw new Error('Session not found');
  await replyViaAttach(id, session.cwd, '\r', { raw: true });
}

/** Bytes per write into the hidden attach PTY: well below the 1024-byte input buffer of a PTY */
const ATTACH_PIECE_BYTES = 256;
const ATTACH_PIECE_GAP_MS = 30;
/** Enter waits for this much silence after the text, at most ATTACH_ENTER_CAP_MS */
const ATTACH_ENTER_QUIET_MS = 700;
const ATTACH_ENTER_CAP_MS = 4000;

/**
 * Cuts the keys of a message into writes of at most ATTACH_PIECE_BYTES bytes, never inside a
 * character or a Shift+Enter sequence (`ESC[13;2u`).
 */
export function attachPieces(encoded, max = ATTACH_PIECE_BYTES) {
  // eslint-disable-next-line no-control-regex -- ESC starts the Shift+Enter sequence we must not split
  const units = encoded.match(/\x1b\[13;2u|[\s\S]/gu) ?? [];
  const pieces = [];
  let piece = '';
  let bytes = 0;
  for (const unit of units) {
    const size = Buffer.byteLength(unit);
    if (bytes + size > max && piece) {
      pieces.push(piece);
      piece = '';
      bytes = 0;
    }
    piece += unit;
    bytes += size;
  }
  if (piece) pieces.push(piece);
  return pieces;
}

/** Esc through `claude attach`: interrupts the running turn like the key in the TUI */
export async function interruptSession(id) {
  const session = await findSession(id);
  if (!session) throw new Error('Session not found');
  await replyViaAttach(id, session.cwd, '\x1b', { raw: true });
  triggerRefresh();
}

/**
 * `raw`: write the keys as they are, without Enter (interrupt). The `claude attach` runs in a
 * holder (kind `delivery`), so the server holds no PTY master; a restart ends a cut-off one.
 */
async function replyViaAttach(id, cwd, message, { raw = false } = {}) {
  const bin = resolveClaudeBinary();
  if (!bin) throw new Error('Claude CLI not found');
  const proc = await spawnHeldPty({
    id: `delivery-${id}-${Date.now()}`,
    kind: 'delivery',
    file: bin,
    args: ['attach', id],
    cols: 140,
    rows: 40,
    cwd: fs.existsSync(cwd || '') ? cwd : os.homedir(),
    env: { ...process.env, TERM: 'xterm-256color' },
  });
  return new Promise((resolve, reject) => {
    let output = '';
    let settled = false;
    let quietTimer = null;
    let capTimer = null;
    let sent = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(quietTimer);
      clearTimeout(capTimer);
      clearTimeout(hardTimeout);
      try {
        proc.kill();
      } catch {
        // already exited
      }
      if (error) reject(error);
      else resolve();
    };
    const hardTimeout = setTimeout(() => finish(new Error('Timed out delivering reply')), 25000);

    // Timing is a best-effort heuristic: the CLI has no "prompt ready" signal, so we wait for
    // the output to go quiet (1.2 s), type, press Enter, give the session 2.5 s to accept the
    // input and then detach. A running turn's spinner never goes quiet: 6 s after the first
    // output we type anyway, and the CLI queues the input until the turn ends.
    // The text goes in in small pieces: one write of more than 1024 bytes into the PTY cut the
    // text and lost its Enter (two lost messages on 05.12., docs/konzept-nachrichtenzustellung.md).
    // Enter waits until the session stopped echoing the text, else it lands inside the paste.
    let lastOutputAt = Date.now();
    const typeReply = () => {
      if (sent) return;
      sent = true;
      // Multi-line replies use Shift+Enter (CSI u) so they stay in one prompt
      const encoded = raw ? message : message.replace(/\r?\n/g, '\x1b[13;2u');
      const pieces = raw ? [encoded] : attachPieces(encoded);
      const typedAt = Date.now();
      const pressEnter = () => {
        if (settled) return;
        const quiet = Date.now() - lastOutputAt >= ATTACH_ENTER_QUIET_MS;
        if (!raw && !quiet && Date.now() - typedAt < ATTACH_ENTER_CAP_MS) {
          setTimeout(pressEnter, 100);
          return;
        }
        if (!raw) proc.write('\r');
        // Give the session time to accept the input, then detach with Ctrl+Z
        setTimeout(() => {
          proc.write('\x1a');
          setTimeout(() => finish(), 1500);
        }, 2500);
      };
      const typePiece = (index) => {
        if (settled) return;
        if (index >= pieces.length) {
          setTimeout(pressEnter, 300);
          return;
        }
        proc.write(pieces[index]);
        setTimeout(() => typePiece(index + 1), ATTACH_PIECE_GAP_MS);
      };
      typePiece(0);
    };

    proc.onData((data) => {
      output += data;
      lastOutputAt = Date.now();
      if (sent) return;
      // Wait until output goes quiet (prompt rendered) before typing
      clearTimeout(quietTimer);
      quietTimer = setTimeout(typeReply, 1200);
      capTimer ??= setTimeout(typeReply, 6000);
    });
    proc.onExit(({ exitCode }) => {
      // An unknown session ends `attach` by itself. Never search `output` for error texts while it
      // runs: it is the session's screen, and any "not found" in the chat would match.
      const said = output.replace(ANSI_ESCAPE_RE, '').trim().slice(-300);
      if (sent) finish();
      else
        finish(new Error(`attach exited before the prompt was ready (code ${exitCode}): ${said}`));
    });
    proc.start();
  });
}

// ---------------------------------------------------------------------------
// Daemon
// ---------------------------------------------------------------------------

export async function daemonStatus() {
  const result = await runClaude(['daemon', 'status'], { timeout: 15000 });
  return parseDaemonStatus(`${result.stdout}\n${result.stderr}`);
}

export async function daemonStop(options = {}) {
  const args = ['daemon', 'stop'];
  if (options.any) args.push('--any');
  if (options.keepWorkers) args.push('--keep-workers');
  const result = await runClaude(args, { timeout: 30000 });
  triggerRefresh();
  return { output: `${result.stdout}\n${result.stderr}`.trim(), code: result.code };
}

// ---------------------------------------------------------------------------
// Discovery: subagents, repos, past sessions, slash commands
// ---------------------------------------------------------------------------

function parseFrontmatter(content) {
  const match = String(content).match(/^---\s*\n([\s\S]*?)\n---/);
  const meta = {};
  if (!match) return meta;
  let block = null;
  for (const line of match[1].split('\n')) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kv) {
      const value = kv[2].trim();
      // `key: >` / `key: |`: the indented lines below are the value, joined
      block = /^[>|][-+]?$/.test(value) ? kv[1] : null;
      meta[kv[1]] = block ? '' : value.replace(/^["']|["']$/g, '');
    } else if (block && /^\s/.test(line)) {
      meta[block] = `${meta[block]} ${line.trim()}`.trim();
    }
  }
  return meta;
}

async function listMarkdownDefinitions(dir, source) {
  const items = [];
  try {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const content = await fsp.readFile(path.join(dir, entry.name), 'utf-8').catch(() => '');
      const meta = parseFrontmatter(content);
      items.push({
        name: meta.name || entry.name.replace(/\.md$/, ''),
        description: meta.description || '',
        model: meta.model || null,
        source,
        path: path.join(dir, entry.name),
      });
    }
  } catch {
    // directory missing
  }
  return items;
}

/**
 * Custom subagents visible from a directory (project + user level).
 */
export async function listSubagents(cwd) {
  const project = cwd
    ? await listMarkdownDefinitions(path.join(cwd, '.claude', 'agents'), 'project')
    : [];
  const user = await listMarkdownDefinitions(path.join(CLAUDE_HOME, 'agents'), 'user');
  const seen = new Set();
  return [...project, ...user].filter((a) => {
    if (seen.has(a.name)) return false;
    seen.add(a.name);
    return true;
  });
}

/** stat that follows symlinks; null when missing */
async function statFollow(p) {
  return fsp.stat(p).catch(() => null);
}

async function readMeta(file) {
  return parseFrontmatter(await fsp.readFile(file, 'utf-8').catch(() => ''));
}

/** `file` resolved (symlinks followed) lies inside the real directory `root`; no root = any */
async function within(file, root) {
  if (!root) return true;
  const real = await fsp.realpath(file).catch(() => null);
  return Boolean(real && (real === root || real.startsWith(root + path.sep)));
}

/**
 * `<dir>/<skill>/SKILL.md` entries (symlinked folders included) as `<prefix><name>`; with `root`,
 * only files whose real path lies inside it
 */
async function readSkillsDir(dir, prefix, source, out, root = null) {
  const names = await fsp.readdir(dir).catch(() => []);
  for (const entry of names) await readSkill(path.join(dir, entry), prefix, source, out, root);
}

/** One `<dir>/SKILL.md` skill; `disable-model-invocation` keeps it in the `/` menu */
async function readSkill(dir, prefix, source, out, root = null) {
  const skillFile = path.join(dir, 'SKILL.md');
  if (!(await statFollow(skillFile))?.isFile() || !(await within(skillFile, root))) return;
  const meta = await readMeta(skillFile);
  if (meta['user-invocable'] === 'false') return;
  out.push({
    name: prefix + (meta.name || path.basename(dir)),
    description: meta.description || '',
    source,
  });
}

/**
 * Commands and skills of a plugin as Claude Code loads them (plugins-reference, "How each key
 * combines with its default location"): manifest `commands` (paths or a name → {description}
 * map) replace `commands/`, manifest `skills` add to `skills/` (a container dir or a skill dir).
 */
async function readPlugin(dir, prefix, out, { commands = true } = {}) {
  const manifest = (await readJson(path.join(dir, '.claude-plugin', 'plugin.json'))) || {};
  const root = await fsp.realpath(dir).catch(() => null);
  if (!root) return;
  // manifest paths must exist and resolve inside the plugin root (symlinks resolved), as Claude
  // Code requires (manifest-reference, "Containment and existence")
  const contained = async (p) => {
    const real = await fsp.realpath(path.resolve(root, p)).catch(() => null);
    return real && (real === root || real.startsWith(root + path.sep)) ? real : null;
  };
  const paths = async (value) => {
    const list = [].concat(value ?? []).filter((p) => typeof p === 'string');
    return (await Promise.all(list.map(contained))).filter(Boolean);
  };
  const declared = manifest.commands;
  const isMap = declared && typeof declared === 'object' && !Array.isArray(declared);
  if (commands && isMap) {
    for (const [name, entry] of Object.entries(declared)) {
      const hasSource = typeof entry?.source === 'string';
      // exactly one of `source` or `content`, else the entry fails validation
      if (hasSource === (typeof entry?.content === 'string')) continue;
      let meta = {};
      if (hasSource) {
        const file = await contained(entry.source);
        if (!file?.endsWith('.md') || !(await statFollow(file))?.isFile()) continue;
        meta = await readMeta(file);
        if (meta['user-invocable'] === 'false') continue;
      }
      out.push({
        name: prefix + name,
        description: entry.description || meta.description || '',
        source: 'plugin',
      });
    }
  } else if (commands) {
    for (const full of declared == null ? [path.join(root, 'commands')] : await paths(declared)) {
      const st = await statFollow(full);
      if (st?.isDirectory()) await readCommandsDir(full, prefix, 'plugin', out, root);
      else if (st?.isFile() && full.endsWith('.md'))
        await readCommandFile(full, prefix, 'plugin', out, root);
    }
  }
  for (const skillDir of [path.join(root, 'skills'), ...(await paths(manifest.skills))]) {
    if ((await statFollow(path.join(skillDir, 'SKILL.md')))?.isFile())
      await readSkill(skillDir, prefix, 'plugin', out, root);
    else await readSkillsDir(skillDir, prefix, 'plugin', out, root);
  }
}

async function readCommandFile(file, prefix, source, out, root = null) {
  if (!(await within(file, root))) return;
  const meta = await readMeta(file);
  if (meta['user-invocable'] === 'false') return;
  out.push({
    name: prefix + path.basename(file).replace(/\.md$/, ''),
    description: meta.description || '',
    source,
  });
}

/** `<dir>/**.md` commands; a file in a subfolder is `<folder>:<name>` */
async function readCommandsDir(dir, prefix, source, out, root = null, depth = 0) {
  if (depth > 4) return;
  const names = await fsp.readdir(dir).catch(() => []);
  for (const entry of names) {
    const full = path.join(dir, entry);
    const st = await statFollow(full);
    if (!st) continue;
    if (st.isDirectory()) {
      await readCommandsDir(full, `${prefix}${entry}:`, source, out, root, depth + 1);
    } else if (st.isFile() && entry.endsWith('.md')) {
      await readCommandFile(full, prefix, source, out, root);
    }
  }
}

/** Project dirs Claude reads `.claude/` from: cwd up to the git root (cwd only outside git) */
function projectDirs(cwd) {
  const dirs = [];
  let dir = path.resolve(cwd);
  for (;;) {
    dirs.push(dir);
    if (fs.existsSync(path.join(dir, '.git'))) return dirs;
    const parent = path.dirname(dir);
    if (parent === dir) return [path.resolve(cwd)];
    dir = parent;
  }
}

/** Install paths of the plugins enabled in user, project and local settings */
async function enabledPluginDirs(cwd, claudeHome) {
  const installed = (await readJson(path.join(claudeHome, 'plugins', 'installed_plugins.json')))
    ?.plugins;
  if (!installed || typeof installed !== 'object') return [];
  const settingsFiles = [path.join(claudeHome, 'settings.json')];
  if (cwd)
    for (const dir of projectDirs(cwd).reverse())
      settingsFiles.push(
        path.join(dir, '.claude', 'settings.json'),
        path.join(dir, '.claude', 'settings.local.json')
      );
  const enabled = {};
  for (const file of settingsFiles) Object.assign(enabled, (await readJson(file))?.enabledPlugins);
  const out = [];
  for (const [id, on] of Object.entries(enabled)) {
    if (on !== true || !Array.isArray(installed[id])) continue;
    const install = installed[id].find((i) => typeof i?.installPath === 'string');
    if (install) out.push({ plugin: id.split('@')[0], dir: install.installPath });
  }
  return out;
}

/**
 * Claude skills omp gets through the skills overlay: user skills and the skills of enabled
 * plugins, un-namespaced as omp lists them (`/skill:<name>`).
 */
export async function listClaudeSkills(cwd, { claudeHome = CLAUDE_HOME } = {}) {
  const found = [];
  await readSkillsDir(path.join(claudeHome, 'skills'), '', 'user', found);
  for (const { dir } of await enabledPluginDirs(cwd, claudeHome))
    await readPlugin(dir, '', found, { commands: false });
  const seen = new Set();
  return found.filter((c) => !seen.has(c.name) && seen.add(c.name));
}

/**
 * Slash commands / skills Claude Code offers in `cwd`: project `.claude` dirs up to the git
 * root, the user's commands and skills (symlinks followed, claude.ai-synced ones included),
 * and the skills and commands of enabled plugins as `<plugin>:<name>`. Also feeds the dispatch
 * input, whose own built-ins come first.
 */
export async function listSlashCommands(cwd, { claudeHome = CLAUDE_HOME } = {}) {
  const builtins = [
    {
      name: 'resume',
      description: 'Resume a past session as a background session',
      source: 'builtin',
    },
    {
      name: 'model',
      description: 'Set the dispatch model (e.g. /model opus, /model default)',
      source: 'builtin',
    },
    {
      name: 'effort',
      description: 'Set the dispatch effort level (/effort high)',
      source: 'builtin',
    },
  ];
  const found = [];
  if (cwd)
    for (const dir of projectDirs(cwd)) {
      await readCommandsDir(path.join(dir, '.claude', 'commands'), '', 'project', found);
      await readSkillsDir(path.join(dir, '.claude', 'skills'), '', 'project', found);
    }
  await readCommandsDir(path.join(claudeHome, 'commands'), '', 'user', found);
  await readSkillsDir(path.join(claudeHome, 'skills'), '', 'user', found);
  const synced = path.join(claudeHome, 'skills', 'synced');
  for (const bucket of await fsp.readdir(synced).catch(() => []))
    await readSkillsDir(path.join(synced, bucket), '', 'user', found);
  for (const { plugin, dir } of await enabledPluginDirs(cwd, claudeHome))
    await readPlugin(dir, `${plugin}:`, found);
  const seen = new Set();
  return [...builtins, ...found].filter((c) => {
    if (seen.has(c.name)) return false;
    seen.add(c.name);
    return true;
  });
}

function execGit(args, cwd) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: 5000 }, (error, stdout) =>
      resolve(error ? '' : String(stdout))
    );
  });
}

/**
 * Directories that can be targeted with `@<repo>`:
 * git repos one level below cwd, registered worktrees, and directories with existing sessions.
 */
export async function listRepos(cwd, sessions = []) {
  const repos = new Map();
  const add = (dir, source) => {
    if (!dir || /\s/.test(path.basename(dir))) return;
    const name = path.basename(dir);
    if (!repos.has(name)) repos.set(name, { name, path: dir, source });
  };
  if (cwd && fs.existsSync(cwd)) {
    try {
      const entries = await fsp.readdir(cwd, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory() && fs.existsSync(path.join(cwd, entry.name, '.git'))) {
          add(path.join(cwd, entry.name), 'repo');
        }
      }
    } catch {
      // unreadable
    }
    const porcelain = await execGit(['worktree', 'list', '--porcelain'], cwd);
    for (const line of porcelain.split('\n')) {
      if (line.startsWith('worktree ')) add(line.slice(9).trim(), 'worktree');
    }
  }
  for (const session of sessions) {
    if (session.cwd && session.cwd !== cwd) add(session.cwd, 'session');
  }
  return [...repos.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Past sessions for the /resume picker (newest first), read from transcripts.
 */
export async function listPastSessions(options = {}) {
  const limit = options.limit || 50;
  const query = (options.query || '').toLowerCase();
  const results = [];
  let projectDirs = [];
  try {
    projectDirs = (await fsp.readdir(PROJECTS_DIR, { withFileTypes: true })).filter((d) =>
      d.isDirectory()
    );
  } catch {
    return [];
  }
  const wantedSlug = options.cwd ? projectSlug(options.cwd) : null;
  const jobsBySession = new Map();
  try {
    for (const entry of await fsp.readdir(JOBS_DIR, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const state = await readJson(path.join(JOBS_DIR, entry.name, 'state.json'), null);
      if (state?.sessionId)
        jobsBySession.set(state.sessionId, {
          id: entry.name,
          name: state.name || null,
          state: state.state,
        });
    }
  } catch {
    // no jobs
  }
  for (const dir of projectDirs) {
    if (wantedSlug && dir.name !== wantedSlug) continue;
    const dirPath = path.join(PROJECTS_DIR, dir.name);
    let files = [];
    try {
      files = (await fsp.readdir(dirPath)).filter((f) => f.endsWith('.jsonl'));
    } catch {
      continue;
    }
    for (const file of files) {
      const full = path.join(dirPath, file);
      let stat;
      try {
        stat = await fsp.stat(full);
      } catch {
        continue;
      }
      const sessionId = file.replace(/\.jsonl$/, '');
      const head = await readHead(full, 16 * 1024);
      let title = null;
      let cwd = null;
      let firstPrompt = null;
      for (const line of head.split('\n')) {
        if (!line.trim()) continue;
        let record;
        try {
          record = JSON.parse(line);
        } catch {
          continue;
        }
        if (record.type === 'ai-title' && record.aiTitle) title = record.aiTitle;
        if (!cwd && record.cwd) cwd = record.cwd;
        if (!firstPrompt && record.type === 'user' && record.message) {
          const text = contentToText(record.message.content).trim();
          if (text) firstPrompt = text.slice(0, 200);
        }
        if (title && cwd && firstPrompt) break;
      }
      const job = jobsBySession.get(sessionId) || null;
      const entry = {
        sessionId,
        id: job?.id || null,
        name: job?.name || title || firstPrompt || sessionId.slice(0, 8),
        firstPrompt,
        cwd: cwd || null,
        projectSlug: dir.name,
        lastActivity: stat.mtimeMs,
        size: stat.size,
        state: job?.state || null,
      };
      if (
        query &&
        !`${entry.name} ${entry.firstPrompt || ''} ${entry.sessionId} ${entry.id || ''}`
          .toLowerCase()
          .includes(query)
      ) {
        continue;
      }
      results.push(entry);
    }
  }
  results.sort((a, b) => b.lastActivity - a.lastActivity);
  return results.slice(0, limit);
}

async function readHead(file, bytes) {
  const handle = await fsp.open(file, 'r');
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return buffer.subarray(0, bytesRead).toString('utf-8');
  } finally {
    await handle.close();
  }
}

// ---------------------------------------------------------------------------
// Watcher: refreshes sessions on store changes while clients are subscribed and emits diffs
// ---------------------------------------------------------------------------

let subscriberCount = 0;
let lastSnapshot = new Map();
/** The list of the last refresh while the watcher runs: kept current by the store watches */
let latestSessions = null;
/** Claude part of the last full refresh: the omp-only refresh lists omp next to it */
let latestClaude = null;
/** Full refresh (`claude agents --json` and omp) */
let scheduler = null;
/** omp-only refresh: omp store changes and agent pane output never wait for the Claude CLI */
let ompScheduler = null;
let watches = null;

/** What of a row changes the list a client sees: the watcher pushes the sessions when one key differs */
export function snapshotKey(session) {
  const { question, held } = session;
  return `${session.state}|${session.displayState}|${session.status}|${session.detail}|${session.name}|${session.pinned}|${session.order}|${session.links.length}|${session.waitingFor}|${question?.source}|${question?.text}|${held?.length ?? 0}|${session.unansweredThreads ?? 0}`;
}

/**
 * The host tells the rows how many threads of an orchestrator wait for an answer (the host knows
 * its threads); `fn(row, rows)` gets the rows of the refresh in progress - the host must not list
 * them again - and answers null for every other row
 */
let unansweredProvider = null;
export function setUnansweredThreads(fn) {
  unansweredProvider = fn;
}

/** The rows with the count of their unanswered threads (the orchestrator rows only) */
async function withUnanswered(sessions) {
  if (!unansweredProvider) return sessions;
  const out = [];
  for (const session of sessions) {
    const count = await unansweredProvider(session, sessions).catch(() => null);
    out.push(count === null ? session : { ...session, unansweredThreads: count });
  }
  return out;
}

async function refreshSessions() {
  watches?.ensure(); // a store created since (first job, first omp run) gets its watch
  const panes = agentPanes();
  const [claude, omp] = await Promise.all([
    listClaudeSessions({ all: true }, panes).catch((error) => {
      agentEvents.emit('error', { message: error.message });
      return null;
    }),
    listScopedOmpSessions({}, panes),
  ]);
  if (!scheduler) return; // unsubscribed meanwhile
  // A failing CLI keeps the Claude rows it listed last; omp rows stay current
  latestClaude = claude ?? latestClaude ?? [];
  const sessions = [...(claude ?? latestClaude.map((s) => withPane(s, panes))), ...omp];
  publishSessions(await withUnanswered(sessions));
}

async function refreshOmpSessions() {
  const panes = agentPanes();
  const omp = await listScopedOmpSessions({}, panes);
  // before the first full refresh there is no Claude part to list next to it; that one lists omp
  if (!ompScheduler || !latestClaude) return;
  publishSessions(await withUnanswered([...latestClaude.map((s) => withPane(s, panes)), ...omp]));
}

/** Emits `sessions` when the list changed and the notifications of background state changes */
function publishSessions(listed) {
  try {
    // the rail of an open page lists from here: it records the panes and shows the ones a reboot ended
    const sessions = withResumablePanes(listed, livePaneIds());
    latestSessions = sessions;
    // every listing, also when nothing the UI shows changed: a new session id in a pane is not in
    // snapshotKey, orchestrators follow it (orchestratorService.js createPaneFollower)
    agentEvents.emit('refresh', { sessions, livePanes: livePaneIds() });
    const next = new Map(sessions.map((s) => [s.id, s]));
    const notifications = [];
    for (const session of sessions) {
      if (session.kind !== 'background') continue;
      const previous = lastSnapshot.get(session.id);
      if (!previous) continue; // brand-new sessions are not notified (they were just dispatched)
      if (previous.state !== session.state) {
        if (session.state === 'blocked') notifications.push({ type: 'agent_needs_input', session });
        else if (session.state === 'done' && previous.state === 'working' && !session.loop) {
          notifications.push({ type: 'agent_completed', session });
        } else if (session.state === 'failed')
          notifications.push({ type: 'agent_failed', session });
      }
    }
    const changed =
      next.size !== lastSnapshot.size ||
      sessions.some((s) => {
        const previous = lastSnapshot.get(s.id);
        return !previous || snapshotKey(previous) !== snapshotKey(s);
      });
    lastSnapshot = new Map(sessions.map((s) => [s.id, { ...s }]));
    if (changed) agentEvents.emit('sessions', sessions);
    for (const notification of notifications) agentEvents.emit('notify', notification);
  } catch (error) {
    agentEvents.emit('error', { message: error.message });
  }
}

/** An agent pane's output started or stopped: its row turns working / back without the CLI */
const onPaneActivity = () => ompScheduler?.notify();

export function subscribe() {
  subscriberCount += 1;
  if (!scheduler) {
    const full = (scheduler = createRefreshScheduler({
      run: refreshSessions,
      ...REFRESH_TIMING,
    }));
    const omp = (ompScheduler = createRefreshScheduler({
      run: refreshOmpSessions,
      ...OMP_REFRESH_TIMING,
    }));
    watches = watchSources(
      agentWatchSources({ claudeHome: CLAUDE_HOME, ompAgentDir: path.dirname(ompSessionsDir()) }),
      (kind) => (kind === 'omp' || kind === 'ompTerminals' ? omp.notify() : full.notify())
    );
    ptyEvents.on('activity', onPaneActivity);
    full.start();
    omp.start();
  }
  // Idempotent: the SSE route calls it on both `close` and `error` of one request; counting a
  // client twice stopped the watcher while another client still listened
  let unsubscribed = false;
  return () => {
    if (unsubscribed) return;
    unsubscribed = true;
    subscriberCount = Math.max(0, subscriberCount - 1);
    if (subscriberCount === 0 && scheduler) {
      scheduler.stop();
      ompScheduler.stop();
      watches.close();
      ptyEvents.off('activity', onPaneActivity);
      scheduler = null;
      ompScheduler = null;
      watches = null;
      latestSessions = null;
      latestClaude = null;
    }
  };
}

/** Refresh soon (after a mutating command). */
export function triggerRefresh() {
  scheduler?.refreshSoon();
}

/**
 * Emits the list of the last refresh again, for a change the rows do not show themselves (the
 * messages the delivery queue holds): the subscribers add what they know to the same rows. Does
 * nothing while no watcher runs (no list is cached then, and nobody listens).
 */
export function republishSessions() {
  if (latestSessions) agentEvents.emit('sessions', latestSessions);
}

/**
 * All sessions: the watcher's current list while it runs (the store watches keep it fresh),
 * else a fresh `claude agents --json`.
 */
export async function currentSessions() {
  return latestSessions ?? listSessions({ all: true });
}

export function getSubscriberCount() {
  return subscriberCount;
}

export const paths = { CLAUDE_HOME, JOBS_DIR, PINS_FILE, PROJECTS_DIR };
