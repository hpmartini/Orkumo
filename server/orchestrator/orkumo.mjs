#!/usr/bin/env node
/**
 * `orkumo`: CLI of Orkumo orchestrator sessions. The server copies this file to
 * `<data>/orchestrator-bin/orkumo.mjs` (orchestratorService.js, outside the orchestrator
 * workspace) next to a shell wrapper `orkumo` and `orkumo.json` (API address, token file, owner).
 * Self-contained: no imports beyond node builtins.
 * Orchestrators hand out work only through it, so every agent stays visible in Orkumo's rail.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export class CliError extends Error {
  /**
   * @param {number} code - process exit code: 1 API/runtime error, 2 wrong usage or a
   *   `--wait` that ran into its timeout
   */
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

const usage = (message) => new CliError(`${message}\nRun "orkumo help" for usage.`, 2);

export const HELP = `orkumo: hand out and watch work of the agents running in Orkumo

  orkumo agents [--all] [--json]          agents with state, project, branch, PRs, last answer
  orkumo show <id> [--last N] [--json]    recent transcript turns of one agent
  orkumo send [--answer] [--info] [--wait] [--timeout <s>] <id> <message…|->
                                          message an agent (background job or Orkumo pane);
                                          --answer: answer a dialog, --info: a note that needs
                                          no action: kept in its mailbox, it starts no turn and
                                          costs its context nothing; --wait: wait for the
                                          delivery (--timeout <s>, default 600); the flags
                                          come before the message
  orkumo inbox [id] [--unread] [--json]   info messages of an agent (all agents without id):
                                          id, sender, status, time, duration, tokens, first line
  orkumo inbox read <msg-id> [--json]     the whole text of a message: an info message, or one
                                          of the delivery queue (also one it dropped)
  orkumo queue [id] [--json]              held messages of the agents and their delivery history
  orkumo queue withdraw <msg-id>          take back a message of yours that is still held
                                          (needs the token your "send" kept)
  orkumo start --project <path|name> [--harness claude|omp] [--name n] [--thread <id>] [--orchestrator] <prompt…|->
                                          start a new agent in a project; --orchestrator: with
                                          Remote Control (Claude app), workers run without;
                                          from an orchestrator: a thread of its own in your chat;
                                          --thread <id>: a successor (restart, handoff) joins that
                                          thread of "orkumo thread list" instead
  orkumo thread open <title…>             open a thread in your chat for a topic without an agent
                                          ("Project · Topic");
                                          start your answers on it with the tag it prints
  orkumo thread list [--json]             your chat's threads: id, title, project, binding,
                                          entries, last activity (orchestrators only)
  orkumo thread messages [<id>|main] [--json]
                                          entry keys and short text of a thread or the main chat
  orkumo thread rename <id> <Project · Topic…>
                                          name a thread (never one the owner renamed)
  orkumo thread merge <target> <source…>  fold threads into one
  orkumo thread move <entry…> <id|main>   put entries into a thread or back into the main chat
  orkumo thread bind <id> --agent <id> | --status <task>
                                          link an agent (here only) or bind a status task
  orkumo thread close <id>                close a thread
  orkumo thread undo                      take back the last rename/merge/move/bind/close
                                          (thread ids: the full id or a unique prefix)
  orkumo stop <id>                        stop an agent
  orkumo handoff-reset [--pane <id>] [--auto] [--session <id>] [--json]
                                          start Handoff + Reset in a pane (the agent writes a
                                          handoff file, the pane is reset and continues);
                                          --auto: the compaction threshold fired;
                                          --session: the session of the caller (it must be the
                                          session running in that pane)
  orkumo projects [--json]                projects Orkumo knows
  orkumo pty prune [--close] [--json]     PTY masters Orkumo's server holds for no terminal (no
                                          child process on them): a dry run lists them, --close
                                          closes them
  orkumo report <file|->                  send your status report (JSON, schema: report.schema.json)
  orkumo blockade [<key> <text…|->]       report a blockade once: Orkumo sends it to the owner's
                                          recipients unless the key is open already (keys:
                                          start-gate, unreachable:<pane:id|job:id|agent:id>,
                                          queue:<target>:<msg>, approval|decision:<orch>:<entry>);
                                          one line, ≤ 300 chars: cause, since when, options;
                                          without arguments: the known incidents

  "-" reads the message or prompt from stdin.
  ORKUMO_API_URL / ORKUMO_TOKEN override the API address and token; the token is only sent to
  a loopback address (127.0.0.1, localhost, [::1]).`;

/** Flags each command takes; true = boolean, false = takes a value */
const COMMANDS = {
  agents: { json: true, all: true },
  show: { last: false, json: true },
  send: { answer: true, info: true, wait: true, timeout: false, json: true },
  inbox: { unread: true, json: true },
  queue: { json: true },
  start: {
    project: false,
    harness: false,
    name: false,
    thread: false,
    orchestrator: true,
    json: true,
  },
  stop: {},
  'handoff-reset': { pane: false, auto: true, json: true, session: false },
  projects: { json: true },
  pty: { close: true, json: true },
  report: {},
  blockade: { json: true },
  thread: { json: true, agent: false, status: false },
  guard: {},
  help: {},
};
/** Positional arguments before free text starts: the rest is the message / prompt, verbatim */
const TEXT_AFTER = { send: 1, start: 0, thread: 1, blockade: 1 };
/** `thread`: free text after `open` and after `rename <id>`; other subcommands take flags */
const THREAD_TEXT_AFTER = { open: 1, rename: 2 };
const textAfter = (command, args) =>
  command === 'thread' ? (THREAD_TEXT_AFTER[args[0]] ?? Infinity) : TEXT_AFTER[command];

/**
 * `argv` without node and script. Free text (send's message, start's prompt) is taken verbatim
 * once it starts, so a message may contain words like `--force`.
 * @returns {{ command: string, args: string[], flags: Record<string, string|boolean> }}
 */
export function parseArgs(argv) {
  const flags = {};
  const args = [];
  let command = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (command && command in TEXT_AFTER && args.length > textAfter(command, args)) {
      args.push(arg);
      continue;
    }
    if (arg === '--') {
      args.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '-h' || arg === '--help') {
      flags.help = true;
      continue;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = arg.slice(2, eq === -1 ? undefined : eq);
      const known = COMMANDS[command ?? 'help'] ?? {};
      if (!(name in known)) {
        throw usage(`Unknown option --${name}${command ? ` for "${command}"` : ''}.`);
      }
      if (known[name]) {
        if (eq !== -1) throw usage(`--${name} takes no value.`);
        flags[name] = true;
        continue;
      }
      const value = eq !== -1 ? arg.slice(eq + 1) : argv[++i];
      if (value === undefined || value === '') throw usage(`--${name} needs a value.`);
      flags[name] = value;
      continue;
    }
    if (command === null) {
      if (!(arg in COMMANDS)) throw usage(`Unknown command "${arg}".`);
      command = arg;
    } else {
      args.push(arg);
    }
  }
  return { command: command ?? 'help', args, flags };
}

/** API address and token: env first, then `orkumo.json` the server writes next to the script */
export function loadConfig({ env = process.env, scriptDir } = {}) {
  let file = {};
  try {
    file = JSON.parse(fs.readFileSync(path.join(scriptDir, 'orkumo.json'), 'utf8')) || {};
  } catch {
    // no config file: defaults below
  }
  const apiUrl = String(env.ORKUMO_API_URL || file.apiUrl || 'http://127.0.0.1:3099/api').replace(
    /\/+$/,
    ''
  );
  let token = env.ORKUMO_TOKEN || null;
  // The server only asks for it with loopback trust off (DEVORBIT_TRUST_LOOPBACK=false)
  if (!token && file.tokenFile) {
    try {
      token = fs.readFileSync(file.tokenFile, 'utf8').trim() || null;
    } catch {
      token = null;
    }
  }
  return {
    apiUrl,
    token,
    workspace: file.workspace || path.join(path.dirname(scriptDir || '.'), 'orchestrator'),
    // Who Orkumo's settings name as owner (agentView.ownerName)
    owner: typeof file.owner === 'string' && file.owner ? file.owner : 'the owner',
  };
}

/** True for http(s) URLs on 127.0.0.0/8, localhost or [::1] */
export function isLoopbackUrl(url) {
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return host === 'localhost' || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host);
}

/**
 * `api(method, route, body?)` against the local Orkumo API; errors become CliErrors. `paneId`
 * (ORKUMO_PANE_ID, set on every agent pane): sent as X-Orkumo-Pane so the server knows the caller
 * is an agent and which pane, e.g. to let an orchestrator end itself but no other
 */
export function createApi({ apiUrl, token, fetch = globalThis.fetch, paneId }) {
  // The pairing token unlocks the whole Orkumo API: never hand it to another host
  if (token && !isLoopbackUrl(apiUrl)) {
    throw new CliError(
      `Refusing to send the Orkumo token to ${apiUrl}: only loopback addresses (127.0.0.1, localhost, [::1]) are allowed. Fix ORKUMO_API_URL or orkumo.json.`
    );
  }
  return async function api(method, route, body, extraHeaders = {}) {
    let res;
    try {
      res = await fetch(`${apiUrl}${route}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'X-DevOrbit-Token': token } : {}),
          ...(paneId ? { 'X-Orkumo-Pane': paneId } : {}),
          ...extraHeaders,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      throw new CliError(
        `Orkumo is not reachable at ${apiUrl} (${error.message}). Start the Orkumo app, or set ORKUMO_API_URL.`
      );
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      let message = (data && data.error) || text || res.statusText;
      if (Array.isArray(data?.errors)) message += `\n  ${data.errors.join('\n  ')}`;
      if (res.status === 401)
        message += ' (the API wants the pairing token: set ORKUMO_TOKEN or restart Orkumo)';
      const error = new CliError(`${method} ${route} failed (${res.status}): ${message}`);
      error.status = res.status;
      throw error;
    }
    return data;
  };
}

const enc = encodeURIComponent;

/** The agent `ref` names: id, session uuid, pane id, exact name, or a unique id prefix */
export function findAgent(agents, ref) {
  const exact = agents.find((a) => a.id === ref || a.sessionId === ref || a.paneId === ref);
  if (exact) return exact;
  for (const match of [
    (a) => a.name === ref,
    (a) => a.id.startsWith(ref) || (a.sessionId || '').startsWith(ref),
  ]) {
    const hits = agents.filter(match);
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) {
      throw new CliError(
        `"${ref}" matches ${hits.length} agents: ${hits.map((a) => a.id).join(', ')}. Use the full id.`
      );
    }
  }
  throw new CliError(`No agent "${ref}". Run "orkumo agents --all" to list them.`);
}

/** Where a message to `agent` goes: a background job's reply, else the pane it runs in */
export function sendRoute(agent) {
  if (agent.kind === 'background') return `/agents/${enc(agent.id)}/reply`;
  if (agent.paneId) return `/agents/panes/${enc(agent.paneId)}/message`;
  return null;
}

/**
 * The delivery-queue target of an agent: its background job, else the pane it runs in. Same
 * choice as sendRoute makes, so `orkumo queue <id>` filters what `orkumo send <id>` reaches.
 */
function sendTarget(agent) {
  if (agent.kind === 'background') return `job:${agent.id}`;
  if (agent.paneId) return `pane:${agent.paneId}`;
  return null;
}

/** One line of metadata of a mailbox or queue message; what is not known says so */
export function formatMailMeta(m) {
  const unknown = 'unknown';
  const from =
    typeof m.from === 'string'
      ? m.from
      : m.from
        ? [m.from.name, m.from.id].filter(Boolean).join(' · ')
        : unknown;
  const duration = Number.isFinite(m.durationMs)
    ? `${Math.round(m.durationMs / 60000)} min`
    : unknown;
  const tokens = Number.isFinite(m.tokens) ? `${m.tokens} tokens` : `tokens ${unknown}`;
  const state = m.kind === 'queue' ? m.state : (m.status ?? unknown);
  const read = m.kind === 'queue' ? '' : m.readAt ? ' · read' : ' · unread';
  return `${m.id} · from ${from} · ${state} · ${m.createdAt ?? unknown} · ${duration} · ${tokens}${read}`;
}

/** How long `orkumo send --wait` waits, and how often it asks the queue about the message */
const WAIT_TIMEOUT_S = 600;
const WAIT_INTERVAL_MS = 2000;

/**
 * The first line of a message, shortened: the sender line `orkumo send` puts in front says
 * nothing about the message itself, so it is skipped.
 */
function messagePreview(text, max = 80) {
  const lines = String(text || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const first = lines.find((line) => !/^\[[^\]]*via orkumo send[^\]]*\]$/.test(line)) ?? '';
  return first.length > max ? `${first.slice(0, max - 1)}…` : first;
}

const WITHDRAW_TOKEN_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

/**
 * Where the CLI keeps the withdraw tokens of the messages it sent: one file per message id (mode
 * 0600) in a directory of the calling user (mode 0700) under the OS temp dir. The server hands the
 * token out once, in the answer to the send; only the sender holds it, and `queue withdraw` needs it.
 */
export const defaultWithdrawDir = () =>
  path.join(os.tmpdir(), `orkumo-withdraw-${process.getuid?.() ?? 'user'}`);

const tokenFile = (dir, id) => (/^[\w.-]{1,200}$/.test(id) ? path.join(dir, id) : null);

/** Keeps `token` for message `id`; best effort (a message that cannot be withdrawn later still sent). Drops files older than a week. */
export function saveWithdrawToken(dir, id, token, now = Date.now()) {
  const file = tokenFile(dir, id);
  if (!file || typeof token !== 'string' || !token) return;
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const name of fs.readdirSync(dir)) {
      const old = path.join(dir, name);
      if (now - fs.statSync(old).mtimeMs > WITHDRAW_TOKEN_MAX_AGE_MS)
        fs.rmSync(old, { force: true });
    }
    fs.writeFileSync(file, token, { mode: 0o600 });
  } catch {
    // no token file: `queue withdraw` will say it has none
  }
}

/** The token kept for message `id`, or null */
export function loadWithdrawToken(dir, id) {
  const file = tokenFile(dir, id);
  if (!file) return null;
  try {
    return fs.readFileSync(file, 'utf8').trim() || null;
  } catch {
    return null;
  }
}

/** The session the CLI runs in (see senderLine); '' outside an agent */
export const senderId = (env) =>
  env.ORKUMO_AGENT_ID ||
  (env.PI_SESSION_ID && `omp-${env.PI_SESSION_ID}`) ||
  (env.CLAUDECODE === '1' && env.CLAUDE_CODE_SESSION_ID) ||
  '';

/**
 * Waits for a queued message: the queue's own view of it, until it is delivered, dropped, no
 * longer tracked (`unknown`: it left the history, or the store was reset - that never changes), or
 * the timeout is over. The poll interval and the clock come from the caller, so a test does not
 * wait.
 */
async function waitForDelivery(api, id, { timeoutMs, intervalMs, clock }) {
  const started = clock();
  for (;;) {
    const status = await api('GET', `/agents/delivery-queue/${enc(id)}`);
    if (['delivered', 'dropped', 'withdrawn', 'unknown'].includes(status?.state)) return status;
    if (clock() - started >= timeoutMs) return status;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/** The queue's held messages per agent and its recent history, at most 20 lines */
const QUEUE_MAX_LINES = 20;
/**
 * Of those, the lines the history keeps (blank line, heading, newest entries) when held messages
 * fill the output: a fresh drop must stay visible
 */
const QUEUE_HISTORY_LINES = 6;

/** When a history record happened (ms since the epoch): its delivery or drop */
const recordTime = (record) =>
  Date.parse(record.deliveredAt || record.withdrawnAt || record.droppedAt || record.createdAt) || 0;

/** `lines` cut to `max` lines, the last one naming how many are left out */
const cutLines = (lines, max) =>
  lines.length <= max
    ? lines
    : [...lines.slice(0, max - 1), `… ${lines.length - (max - 1)} more lines`];

/**
 * The held messages of the queue, one block per agent, and the history of what it delivered or
 * dropped, newest first. Empty: "No held messages.".
 */
function formatQueue(data, { agents = [], now = Date.now() } = {}) {
  const labels = new Map();
  for (const agent of agents) {
    const key = sendTarget(agent);
    if (key) labels.set(key, `${agent.id} (${agent.name || agent.harness})`);
  }
  const label = (key) => labels.get(key) || key;
  const heldLines = [];
  const held = (data?.targets || []).filter((target) => (target.entries || []).length);
  if (!held.length) heldLines.push('No held messages.');
  for (const target of held) {
    heldLines.push(
      target.blocked ? `${label(target.key)}  blocked: ${target.blocked}` : label(target.key)
    );
    for (const entry of target.entries) {
      heldLines.push(
        `  #${entry.position ?? '?'}  ${ago(entry.createdAt, now) ?? '?'}  from ${
          entry.from || entry.source || '?'
        }  ${messagePreview(entry.text)}`
      );
    }
  }
  // The server lists each agent's history oldest first. Newest first, what the cut below takes
  // is the oldest, never the latest drop.
  const history = [...(data?.history || [])].sort((a, b) => recordTime(b) - recordTime(a));
  const historyLines = history.length
    ? [
        '',
        'History:',
        ...history.map((record) => {
          const state = record.deliveredAt
            ? 'delivered'
            : record.withdrawnAt
              ? 'withdrawn'
              : 'dropped';
          const at =
            record.deliveredAt || record.withdrawnAt || record.droppedAt || record.createdAt || '?';
          return `  ${state}  ${at}  ${label(record.key)}  ${record.reason || messagePreview(record.text)}`;
        }),
      ]
    : [];
  const shownHeld = cutLines(
    heldLines,
    QUEUE_MAX_LINES - Math.min(historyLines.length, QUEUE_HISTORY_LINES)
  );
  return [...shownHeld, ...cutLines(historyLines, QUEUE_MAX_LINES - shownHeld.length)].join('\n');
}

/**
 * First line of a message from `orkumo send`. The receiver's harness logs typed text as the user's
 * own; this line names the agent that sent it (Orkumo's chat view renders it as that agent's).
 * Sender: ORKUMO_AGENT_ID, else the calling harness's session: omp's bash tool first, since a
 * Claude session id may be inherited from the shell that started Orkumo; Claude Code's only
 * inside Claude Code (CLAUDECODE=1).
 */
export function senderLine(agents, env) {
  const id = senderId(env);
  if (!id) return '[via orkumo send, sender unknown]';
  const me = agents.find((a) => a.id === id || a.sessionId === id);
  return me
    ? `[from agent ${me.id} "${me.name || me.harness}" via orkumo send]`
    : `[from agent ${id} via orkumo send]`;
}

/** How `agent` is stopped: jobs and omp sessions by id, other pane agents by their pane */
export function stopRoute(agent) {
  if (agent.kind === 'background' || agent.id.startsWith('omp-'))
    return `/agents/${enc(agent.id)}/stop`;
  if (agent.paneId) return `/agents/panes/${enc(agent.paneId)}/stop`;
  return null;
}

const looksLikePath = (ref) => /^(\/|~(\/|$)|\.\.?(\/|$))/.test(ref);

/** Absolute directory of `--project`: a path, or a project name (case-insensitive, unique prefix) */
export function resolveProject(projects, ref, { cwd = process.cwd(), home = os.homedir() } = {}) {
  if (looksLikePath(ref)) return path.resolve(cwd, ref.replace(/^~(?=$|\/)/, home));
  const lower = ref.toLowerCase();
  for (const match of [
    (p) => p.name.toLowerCase() === lower || path.basename(p.path).toLowerCase() === lower,
    (p) => p.name.toLowerCase().startsWith(lower),
  ]) {
    const hits = projects.filter(match);
    if (hits.length === 1) return hits[0].path;
    if (hits.length > 1) {
      throw new CliError(
        `"${ref}" matches several projects: ${hits.map((p) => `${p.name} (${p.path})`).join(', ')}. Pass the path.`
      );
    }
  }
  throw new CliError(`No project "${ref}". Run "orkumo projects", or pass an absolute path.`);
}

export function ago(iso, now) {
  const at = Date.parse(iso || '');
  if (!Number.isFinite(at)) return null;
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

const STATE_LABELS = { 'needs-input': 'needs input', blocked: 'needs input' };
/** PR lines per agent block; jobs that coordinate others can carry dozens */
const MAX_PR_LINES = 3;

/** One agent as a short block for `orkumo agents` */
export function formatAgent(a, now = Date.now()) {
  const state = a.displayState || a.state || 'unknown';
  const where = [a.project, a.branch].filter(Boolean).join('@') || a.cwd || '';
  const lines = [
    [
      a.id,
      STATE_LABELS[state] || state,
      a.harness,
      where,
      JSON.stringify(a.name || ''),
      a.orchestrator ? (a.role ? `[orchestrator: ${a.role}]` : '[orchestrator]') : '',
    ]
      .filter(Boolean)
      .join('  '),
  ];
  if (a.waitingFor) lines.push(`  waiting for: ${a.waitingFor}`);
  const prs = a.prs || [];
  for (const pr of prs.slice(0, MAX_PR_LINES)) {
    lines.push(`  PR ${pr.number ? `#${pr.number} ` : ''}${pr.state || 'open'}: ${pr.url}`);
  }
  if (prs.length > MAX_PR_LINES)
    lines.push(`  … ${prs.length - MAX_PR_LINES} more PRs ("orkumo agents --json" lists all)`);
  if (a.lastText) lines.push(`  last: ${a.lastText}`);
  const active = ago(a.lastActivity, now);
  lines.push(
    `  ${active ? `active ${active}` : 'no activity yet'}${a.paneId ? ' · Orkumo pane' : ''}`
  );
  return lines.join('\n');
}

/** Free text of send/start; "-" reads it from stdin */
async function textArg(parts, readStdin, what) {
  const text = parts.length === 1 && parts[0] === '-' ? await readStdin() : parts.join(' ');
  if (!text.trim()) throw usage(`The ${what} is empty.`);
  return text.trim();
}

const readAllStdin = async () => {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
};

/** Resolves an agent ref against every listed agent (no transcript reads) */
async function agentByRef(api, ref, all = false) {
  if (!ref) throw usage('Which agent? Pass its id from "orkumo agents".');
  const { agents } = await api('GET', '/orchestrator/overview?all=1&text=0');
  return all ? { agent: findAgent(agents, ref), agents } : findAgent(agents, ref);
}

/** Realpath of `target`, also when its last parts do not exist yet (a file about to be written) */
function realpathNearest(target) {
  let dir = target;
  const rest = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(dir), ...rest);
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) return target;
      rest.unshift(path.basename(dir));
      dir = parent;
    }
  }
}

/** Workspace entries an orchestrator must not change: its instructions, settings and skills */
const PROTECTED = ['.claude', '.omp', 'AGENTS.md', 'CLAUDE.md'];
/** Names that point at protected files in a Bash command (also the CLI next to the workspace) */
const PROTECTED_WORDS =
  /(^|[\s'"=/])(\.claude|\.omp|AGENTS\.md|CLAUDE\.md|orchestrator-bin|orkumo\.json|orkumo\.mjs)([\s'"/;|&)>]|$)/;
/** Bash that writes or moves files: redirects, tee, mv/cp/rm/ln/install/chmod, sed -i, dd, truncate */
const BASH_WRITES =
  /(>|\btee\b|\b(mv|cp|rm|ln|install|chmod|chown|truncate|dd|rsync|touch|mkdir|patch)\b|\b(sed|perl)\b[^|;&]*\s-[a-zA-Z]*i)/;

const blocked = (workspace, target) =>
  `Orchestrators only edit NOTES.md and plain files in their workspace (${workspace}), never its .claude, .omp, AGENTS.md or CLAUDE.md, nor anything outside; blocked: ${target}. Delegate the change to an agent with "orkumo send" or "orkumo start".`;

/**
 * PreToolUse hook of Claude Code orchestrators (`orkumo guard`, wired in .claude/settings.json):
 * a message when the call may not pass, null when it may. Edits must target a plain file inside
 * the workspace (not .claude/.omp/AGENTS.md/CLAUDE.md). Bash commands that look like they write
 * to those names are denied too: best effort only, a shell can always obfuscate; the hard
 * boundary is that the CLI and its config live outside the workspace, read-only.
 */
export function guardDecision(input, workspace) {
  const toolInput = (input && input.tool_input) || {};
  if (input && input.tool_name === 'Bash') {
    const command = typeof toolInput.command === 'string' ? toolInput.command : '';
    return BASH_WRITES.test(command) && PROTECTED_WORDS.test(command)
      ? blocked(workspace, command)
      : null;
  }
  const target = toolInput.file_path || toolInput.notebook_path || toolInput.path;
  if (typeof target !== 'string' || !target) return null;
  const root = realpathNearest(path.resolve(workspace));
  const real = realpathNearest(path.resolve((input && input.cwd) || workspace, target));
  if (!real.startsWith(root + path.sep)) return blocked(workspace, target);
  const first = path.relative(root, real).split(path.sep)[0];
  return PROTECTED.includes(first) ? blocked(workspace, target) : null;
}

/** Shown name as the chat panel shows it: "Project · Task", a doubled part once */
export const threadTitle = (name) =>
  [...new Set([name.project, name.task].filter(Boolean))].join(' · ');

const oneLine = (text, max = 100) => {
  const line = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/**
 * Threads of the calling orchestrator with their entry counts and last activity, and the main
 * chat's: counted from the transcript as the chat panel routes it
 */
export function threadSummary({ threads, entries }) {
  const stats = (id) => {
    const mine = entries.filter((e) => e.thread === id);
    const last = Math.max(0, ...mine.map((e) => e.ts || 0));
    return { entries: mine.length, lastActivity: last ? new Date(last).toISOString() : null };
  };
  return {
    threads: threads.map((t) => ({
      id: t.id,
      title: threadTitle(t.name),
      project: t.name.project,
      binding: t.binding ?? null,
      agents: t.agents,
      closed: t.closed,
      mergedInto: t.mergedInto ?? null,
      renamed: !!t.renamed,
      ...stats(t.id),
    })),
    main: stats(null),
  };
}

/** `orkumo thread …`: open, list, messages and the tidy-up actions; orchestrators only */
async function threadCommand(api, args, flags, { out, json, now, readStdin, session }) {
  const [sub, ...rest] = args;
  if (!sub)
    throw usage('thread takes open, list, messages, rename, merge, move, bind, close or undo.');
  if (!session)
    throw new CliError(
      'Only an orchestrator session can work on its threads: run this inside your orchestrator.'
    );
  const tidy = async (body) => {
    const result = await api('POST', '/orchestrator/threads/tidy', { session, ...body });
    out(`Done: ${result.done}. "orkumo thread undo" takes it back.`);
    return 0;
  };
  const entries = () => api('GET', `/orchestrator/threads/entries?session=${enc(session)}`);
  switch (sub) {
    case 'open': {
      const title = await textArg(rest, readStdin, 'title');
      // "Project · Topic"; one part alone names both (the panel shows it once)
      const at = title.indexOf(' · ');
      const name =
        at > 0
          ? { project: title.slice(0, at), task: title.slice(at + 3) || title.slice(0, at) }
          : { project: title, task: title };
      const { thread } = await api('POST', '/orchestrator/threads', { session, name });
      out(
        `Opened ${thread.tag} (id ${thread.id})\nStart every answer on this topic with this tag, verbatim, as its first line.`
      );
      return 0;
    }
    case 'list': {
      const summary = threadSummary(await entries());
      if (flags.json) return json(summary);
      const lines = summary.threads.map((t) => {
        const bound = t.binding
          ? `status ${t.binding.project}/${t.binding.task ?? t.binding.entry}`
          : t.agents.length
            ? `agents ${t.agents.join(',')}`
            : 'unbound';
        const state = [
          t.closed && 'closed',
          t.mergedInto && `merged into ${t.mergedInto}`,
          t.renamed && 'renamed by the owner',
        ]
          .filter(Boolean)
          .join(', ');
        return `${t.id}  ${t.title}  [project ${t.project}]  ${bound}  ${t.entries} entries  ${ago(t.lastActivity, now) ?? 'no activity'}${state ? `  (${state})` : ''}`;
      });
      lines.push(
        `main  ${summary.main.entries} entries  ${ago(summary.main.lastActivity, now) ?? 'no activity'}`
      );
      out(lines.join('\n'));
      return 0;
    }
    case 'messages': {
      if (rest.length > 1) throw usage('thread messages takes one thread id or "main".');
      const data = await entries();
      const ref = rest[0] ?? 'main';
      let id = null;
      if (ref !== 'main') {
        const hits = data.threads.filter((t) => t.id === ref || t.id.startsWith(ref));
        if (hits.length !== 1)
          throw new CliError(
            hits.length
              ? `"${ref}" matches several threads.`
              : `No thread "${ref}". Run "orkumo thread list".`
          );
        id = hits[0].id;
      }
      const mine = data.entries
        .filter((e) => e.thread === id)
        .map((e) => ({ key: e.key, kind: e.kind, text: oneLine(e.text), ts: e.ts }));
      if (flags.json) return json({ thread: id ?? 'main', entries: mine });
      out(
        mine.length
          ? mine.map((e) => `${e.key}  ${e.kind === 'user' ? 'in ' : 'out'}  ${e.text}`).join('\n')
          : 'No entries.'
      );
      return 0;
    }
    case 'rename': {
      if (!rest[0]) throw usage('thread rename takes <id> "<Project · Topic>".');
      return tidy({
        action: 'rename',
        thread: rest[0],
        title: await textArg(rest.slice(1), readStdin, 'name'),
      });
    }
    case 'merge':
      if (rest.length < 2) throw usage('thread merge takes <target> <source…>.');
      return tidy({ action: 'merge', thread: rest[0], sources: rest.slice(1) });
    case 'move':
      if (rest.length < 2) throw usage('thread move takes <entry…> <thread id|main>.');
      return tidy({ action: 'move', entries: rest.slice(0, -1), to: rest[rest.length - 1] });
    case 'bind': {
      if (rest.length !== 1 || !flags.agent === !flags.status)
        throw usage('thread bind takes <id> and one of --agent <id> or --status <task>.');
      let agent;
      if (flags.agent) {
        const { agents } = await api('GET', '/orchestrator/overview?all=1&text=0');
        agent = findAgent(agents, String(flags.agent)).id;
      }
      return tidy({
        action: 'bind',
        thread: rest[0],
        ...(agent ? { agent } : { status: String(flags.status) }),
      });
    }
    case 'close':
      if (rest.length !== 1) throw usage('thread close takes one thread id.');
      return tidy({ action: 'close', thread: rest[0] });
    case 'undo': {
      if (rest.length) throw usage('thread undo takes no arguments.');
      const { undone } = await api('POST', '/orchestrator/threads/undo', { session });
      out(`Undid: ${undone}.`);
      return 0;
    }
    default:
      throw usage(`Unknown thread command "${sub}".`);
  }
}

/**
 * The pane a Handoff + Reset runs in: `--pane`, else the pane of this session
 * (`ORKUMO_PANE_ID`), else the id of the background job this session belongs to
 * (`CLAUDE_JOB_DIR`, its basename); null when none of them names a pane.
 */
export function handoffResetPane(flag, env = {}) {
  const pane = String(flag || env.ORKUMO_PANE_ID || '').trim();
  if (pane) return pane;
  const jobDir = String(env.CLAUDE_JOB_DIR || '').trim();
  if (!jobDir || jobDir === '/') return null;
  const jobId = path.basename(jobDir);
  return jobId && jobId !== '.' && jobId !== '..' ? jobId : null;
}

/**
 * Runs one CLI invocation.
 * @param {string[]} argv
 * @param {{ fetch?: Function, env?: object, out?: (s: string) => void, err?: (s: string) => void,
 *   readStdin?: () => Promise<string>, cwd?: string, now?: number, scriptDir?: string,
 *   withdrawDir?: string }} deps
 * @returns {Promise<number>} exit code
 */
export async function run(argv, deps = {}) {
  const out = deps.out ?? ((s) => process.stdout.write(`${s}\n`));
  const err = deps.err ?? ((s) => process.stderr.write(`${s}\n`));
  const readStdin = deps.readStdin ?? readAllStdin;
  const now = deps.now ?? Date.now();
  try {
    const { command, args, flags } = parseArgs(argv);
    if (command === 'help' || flags.help) {
      out(HELP);
      return 0;
    }
    const config = loadConfig({ env: deps.env ?? process.env, scriptDir: deps.scriptDir });
    if (command === 'guard') {
      const raw = await readStdin();
      let input = null;
      try {
        input = JSON.parse(raw);
      } catch {
        input = null;
      }
      const message = guardDecision(input, config.workspace);
      if (!message) return 0;
      err(message);
      return 2; // Claude Code: exit 2 blocks the tool call and shows stderr to the model
    }
    const api = createApi({
      ...config,
      fetch: deps.fetch,
      paneId: (deps.env ?? process.env).ORKUMO_PANE_ID,
    });
    /** Prints `data` as JSON; the exit code */
    const json = (data) => {
      out(JSON.stringify(data, null, 2));
      return 0;
    };

    switch (command) {
      case 'agents': {
        const data = await api('GET', `/orchestrator/overview${flags.all ? '?all=1' : ''}`);
        if (flags.json) return json(data);
        if (!data.agents.length) {
          out(
            flags.all
              ? 'No agents.'
              : 'No running agents. "orkumo agents --all" lists finished ones.'
          );
          return 0;
        }
        out(data.agents.map((a) => formatAgent(a, now)).join('\n\n'));
        return 0;
      }
      case 'show': {
        const last = flags.last === undefined ? 10 : Number(flags.last);
        if (!Number.isInteger(last) || last < 1 || last > 100)
          throw usage('--last takes a number from 1 to 100.');
        const agent = await agentByRef(api, args[0]);
        const data = await api(
          'GET',
          `/orchestrator/agents/${enc(agent.id)}/transcript?last=${last}`
        );
        if (flags.json) return json(data);
        out(`${agent.id}  ${JSON.stringify(agent.name || '')}  (${agent.harness}, ${agent.cwd})`);
        if (!data.entries.length) out('No transcript turns yet.');
        for (const e of data.entries) {
          out(`\n── ${e.role}${e.timestamp ? ` · ${ago(e.timestamp, now)}` : ''}\n${e.text}`);
        }
        return 0;
      }
      case 'send': {
        // Checked before anything is sent: a bad value must not leave a queued message behind
        const timeoutS = flags.timeout === undefined ? WAIT_TIMEOUT_S : Number(flags.timeout);
        if (!Number.isFinite(timeoutS) || timeoutS <= 0) {
          throw usage('--timeout takes a number of seconds.');
        }
        const { agent, agents } = await agentByRef(api, args[0], true);
        const text = await textArg(args.slice(1), readStdin, 'message');
        const route = sendRoute(agent);
        if (!route) {
          // the target cannot be reached: a blockade Orkumo reports once (an older server lacks
          // the route, that must not hide the error below)
          const since = `${new Date(deps.clock?.() ?? Date.now()).toISOString().slice(0, 16)}Z`;
          const sender = (senderId(deps.env ?? process.env) || 'unknown sender').slice(0, 40);
          // Orkumo puts `Orkumo blockade [<key>]: ` (up to 101 characters) in front: the agent id
          // is in the key, the text stays within the 300 with it
          await api('POST', '/blockades', {
            key: `unreachable:agent:${agent.id}`.slice(0, 300),
            text: `message from ${sender} not delivered: agent runs outside Orkumo. Since ${since}. Options: start a new agent (orkumo start); message it where it runs.`,
          }).catch(() => {});
          throw new CliError(
            `${agent.id} runs outside Orkumo (no pane, no background job) and cannot be reached. Start a new agent with "orkumo start".`
          );
        }
        if (flags.info && (flags.answer || flags.wait)) {
          throw usage('--info keeps a note in the mailbox: it takes no --answer and no --wait.');
        }
        const env = deps.env ?? process.env;
        const sender = senderId(env);
        const { withdrawToken, ...result } =
          (await api('POST', route, {
            text: `${senderLine(agents, env)}\n\n${text}`,
            // 'answer' goes into the dialog the agent waits in, 'cli' is a plain message
            source: flags.answer ? 'answer' : 'cli',
            ...(sender ? { from: sender } : {}),
            ...(flags.info ? { level: 'info' } : {}),
          })) ?? {};
        // The token to take this message back stays with the sender; it is never printed
        if (result.queued && result.id) {
          saveWithdrawToken(deps.withdrawDir ?? defaultWithdrawDir(), result.id, withdrawToken);
        }
        const label = `${agent.id} (${agent.name || agent.harness})`;
        const id = result?.id ? ` (${result.id})` : '';
        if (result?.kept === 'mailbox') {
          if (flags.json) return json(result);
          out(
            `Kept in the mailbox of ${label}${id}: no turn, read it with "orkumo inbox read ${result.id}".`
          );
          return 0;
        }
        // The server answers 502 for a message the queue dropped at once; a 200 that says the
        // same is no delivery either
        if (result?.delivered === false && !result.queued) {
          if (flags.json) {
            out(JSON.stringify(result, null, 2));
            return 1;
          }
          throw new CliError(
            `Dropped for ${label}${id}: ${result.reason || 'the queue dropped it'}.`,
            1
          );
        }
        if (flags.wait && result?.queued && result?.id) {
          const status = await waitForDelivery(api, result.id, {
            timeoutMs: timeoutS * 1000,
            intervalMs: deps.waitInterval ?? WAIT_INTERVAL_MS,
            clock: deps.clock ?? (() => Date.now()),
          });
          if (flags.json) {
            out(JSON.stringify({ ...result, ...status }, null, 2));
            return status?.state === 'delivered'
              ? 0
              : ['dropped', 'withdrawn', 'unknown'].includes(status?.state)
                ? 1
                : 2;
          }
          if (status?.state === 'delivered') {
            out(`Delivered to ${label} ${status.deliveredAt || ''}`.trim());
            return 0;
          }
          if (status?.state === 'dropped') {
            throw new CliError(
              `Dropped for ${label}${id}: ${status.reason || 'the queue dropped it'}.`,
              1
            );
          }
          if (status?.state === 'withdrawn') {
            throw new CliError(`Withdrawn for ${label}${id}: the message was taken back.`, 1);
          }
          if (status?.state === 'unknown') {
            throw new CliError(
              `Unknown message id ${result.id} (no longer tracked) for ${label}: the queue cannot say whether it was delivered.`,
              1
            );
          }
          if (status?.blocked === 'dialog') {
            throw new CliError(
              `Timed out after ${timeoutS}s: ${label} is waiting on a dialog; answer it with --answer.`,
              2
            );
          }
          throw new CliError(
            `Timed out after ${timeoutS}s: ${label} is still queued at position ${status?.position ?? '?'}.`,
            2
          );
        }
        if (flags.json) return json(result);
        if (result?.queued) {
          const at = result.position ? ` at position ${result.position}` : '';
          out(
            `Queued for ${label}${at}${id}: Orkumo delivers it once the agent has finished its current turn and the messages before it.`
          );
          if (result.blocked === 'dialog') {
            out(`${label} is waiting on a dialog; answer it with --answer.`);
          }
          return 0;
        }
        out(`Sent to ${label}${id}.`);
        return 0;
      }
      case 'inbox': {
        if (args[0] === 'read') {
          if (args.length !== 2) throw usage('inbox read takes one message id.');
          let message;
          try {
            message = await api('GET', `/agents/mailbox/${enc(args[1])}?read=1`);
          } catch (error) {
            if (error.status === 404) throw new CliError(`Unknown message id ${args[1]}.`, 1);
            throw error;
          }
          if (flags.json) return json(message);
          out(formatMailMeta(message));
          if (message.complete === false) {
            out('(only the first 500 characters are kept for a delivered or withdrawn message)');
          }
          out(`\n${message.text}`);
          return 0;
        }
        if (args.length > 1) throw usage('inbox takes one agent id, or read <msg-id>.');
        let to = null;
        if (args[0]) {
          const { agent } = await agentByRef(api, args[0], true);
          to = sendTarget(agent) ?? agent.id;
        }
        const query = [to && `to=${enc(to)}`, flags.unread && 'unread=1'].filter(Boolean).join('&');
        const data = await api('GET', `/agents/mailbox${query ? `?${query}` : ''}`);
        if (flags.json) return json(data);
        if (!data.messages?.length) {
          out(flags.unread ? 'No unread info messages.' : 'No info messages.');
          return 0;
        }
        for (const m of data.messages) out(`${formatMailMeta(m)}\n  ${m.preview}`);
        return 0;
      }
      case 'queue': {
        if (args[0] === 'withdraw') {
          if (args.length !== 2) throw usage('queue withdraw takes one message id.');
          try {
            const dir = deps.withdrawDir ?? defaultWithdrawDir();
            const token = loadWithdrawToken(dir, args[1]);
            if (!token) {
              throw new CliError(
                `Not withdrawn ${args[1]}: no withdraw token for it (only the "orkumo send" that queued it, as the same user, can take it back).`,
                1
              );
            }
            const result = await api(
              'DELETE',
              `/agents/delivery-queue/${enc(args[1])}`,
              undefined,
              { 'X-Orkumo-Withdraw-Token': token }
            );
            fs.rmSync(tokenFile(dir, args[1]), { force: true });
            if (flags.json) return json(result);
            out(`Withdrawn ${args[1]}`);
            return 0;
          } catch (error) {
            const reasons = {
              404: 'unknown message id (no longer tracked)',
              403: 'refused (only the sender that holds the message token may withdraw it)',
              409: 'already delivered or in flight, too late to withdraw',
            };
            if (!reasons[error.status]) throw error;
            throw new CliError(`Not withdrawn ${args[1]}: ${reasons[error.status]}.`, 1);
          }
        }
        if (args.length > 1) throw usage('queue takes one agent id.');
        let target = null;
        let agents = [];
        if (args[0]) {
          const found = await agentByRef(api, args[0], true);
          agents = found.agents;
          target = sendTarget(found.agent);
          if (!target) {
            throw new CliError(
              `${found.agent.id} runs outside Orkumo (no pane, no background job) and has no delivery queue.`
            );
          }
        } else {
          agents = (await api('GET', '/orchestrator/overview?all=1&text=0')).agents || [];
        }
        const data = await api(
          'GET',
          `/agents/delivery-queue${target ? `?target=${enc(target)}` : ''}`
        );
        if (flags.json) return json(data);
        out(formatQueue(data, { agents, now }));
        return 0;
      }
      case 'start': {
        if (!flags.project) throw usage('start needs --project <path|name>.');
        const { projects, defaultHarness } = await api('GET', '/orchestrator/projects');
        const cwd = resolveProject(projects, String(flags.project), { cwd: deps.cwd });
        // --orchestrator means Claude Code (Remote Control) unless --harness says otherwise
        const harness = String(
          flags.harness || (flags.orchestrator ? 'claude' : defaultHarness) || 'claude'
        );
        if (harness !== 'claude' && harness !== 'omp')
          throw usage(`start runs --harness claude or omp, not "${harness}".`);
        const prompt = await textArg(args, readStdin, 'prompt');
        if (prompt.length < 4)
          throw usage('The prompt is too short: say what the agent should do.');
        if (prompt.startsWith('-')) throw usage('The prompt must not start with "-".');
        if (flags.orchestrator && harness !== 'claude')
          throw usage(
            '--orchestrator needs --harness claude: only Claude Code has Remote Control.'
          );
        // an orchestrator gets a thread for the new agent in its chat
        const sender = senderId(deps.env ?? process.env);
        const from = sender ? { orchestrator: sender } : {};
        // a successor names the thread it continues; without it the server infers the topic
        const thread = flags.thread ? { thread: String(flags.thread) } : {};
        if (harness === 'claude') {
          const result = await api('POST', '/agents/dispatch', {
            ...from,
            ...thread,
            prompt,
            cwd,
            // worker: no dialog/plan/remote/artifact tools, strict MCP; orchestrator: Remote
            // Control and a small fixed prompt load (agentService.js DISPATCH_PROFILES)
            profile: flags.orchestrator ? 'orchestrator' : 'worker',
            ...(flags.name ? { name: String(flags.name) } : {}),
          });
          if (flags.json) return json(result);
          out(
            `${result.alreadyRunning ? 'Already running' : 'Started'} ${result.id}${result.name ? ` (${result.name})` : ''}: background Claude Code session in ${cwd}.`
          );
          return 0;
        }
        if (flags.name) err('Note: Oh My Pi names its sessions itself; --name is ignored.');
        const result = await api('POST', '/orchestrator/panes', {
          ...from,
          ...thread,
          harness,
          cwd,
          prompt,
        });
        if (flags.json) return json(result);
        out(`Started omp-${result.sessionId} in Orkumo pane ${result.paneId} (${cwd}).`);
        return 0;
      }
      case 'pty': {
        if (args[0] !== 'prune' || args.length !== 1) throw usage('pty takes "prune".');
        const dryRun = !flags.close;
        const result = await api('POST', '/terminal/pty-prune', { dryRun });
        if (flags.json) {
          json(result);
          return result.error ? 1 : 0;
        }
        if (!result.supported) {
          out('Nothing to prune: only macOS servers are checked (the leak is macOS-only).');
          return 0;
        }
        const head = `${result.masters} PTY master(s) open, ${result.live} with a live terminal, ${result.orphans.length} orphaned`;
        const fds = (list) => list.map((fd) => `fd ${fd}`).join(', ');
        if (dryRun) {
          const list = result.orphans.map((o) => `  fd ${o.fd} (${o.slave})`).join('\n');
          out(`${head}; dry run, nothing closed (--close closes them).${list ? `\n${list}` : ''}`);
        } else {
          out(
            `${head}; closed ${result.closed.length}${result.closed.length ? `: ${fds(result.closed)}` : ''}.`
          );
          if (result.skipped.length) {
            out(`Left open (changed since the check): ${fds(result.skipped)}.`);
          }
        }
        if (result.error) {
          err(`Not checked: ${result.error}`);
          return 1;
        }
        return 0;
      }
      case 'blockade': {
        if (args.length === 0) {
          const data = await api('GET', '/blockades');
          if (flags.json) return json(data);
          if (!data.config.targets.length)
            out('Blockade reports are off: no recipients in agentView.blockadeReports.');
          if (!data.incidents.length) out('No blockades.');
          for (const incident of data.incidents) {
            const state = incident.resolvedAt ? 'resolved' : 'open';
            const sent = incident.sentTo.length ? `sent to ${incident.sentTo.join(', ')}` : '';
            const pending = incident.pending.length ? `pending ${incident.pending.join(', ')}` : '';
            out(`${state}  ${incident.key}  ${[sent, pending].filter(Boolean).join(', ')}`);
            out(`  ${incident.text}`);
          }
          return 0;
        }
        const key = args[0];
        const text = await textArg(args.slice(1), readStdin, 'blockade text');
        const result = await api('POST', '/blockades', { key, text });
        if (flags.json) return json(result);
        if (result.off) {
          out(
            'Blockade reports are off (no recipients in agentView.blockadeReports): report it with "orkumo send".'
          );
        } else if (result.duplicate) {
          out(`Blockade ${key} already reported (open); nothing sent again.`);
        } else {
          const sent = result.sent.length ? `sent to ${result.sent.join(', ')}` : 'not sent yet';
          const pending = result.pending.length
            ? `; Orkumo sends it to ${result.pending.join(', ')} once reachable`
            : '';
          out(`Blockade ${key} recorded, ${sent}${pending}.`);
        }
        return 0;
      }
      case 'report': {
        if (args.length !== 1) throw usage('report takes one file path, or "-" for stdin.');
        let raw;
        try {
          raw =
            args[0] === '-'
              ? await readStdin()
              : fs.readFileSync(path.resolve(deps.cwd ?? process.cwd(), args[0]), 'utf8');
        } catch (error) {
          throw new CliError(`Cannot read the report: ${error.message}`);
        }
        let report;
        try {
          report = JSON.parse(raw);
        } catch (error) {
          throw new CliError(`The report is not valid JSON: ${error.message}`);
        }
        if (!report || typeof report !== 'object' || Array.isArray(report))
          throw new CliError('The report must be a JSON object.');
        // The server checks the sender: always the session this runs in, never what the file says
        const sender = senderId(deps.env ?? process.env);
        report.orchestrator = { ...report.orchestrator, agentId: sender || undefined };
        const { change } = await api('POST', '/orchestrator/reports', report);
        const counts = [
          `${change.opened.length} new`,
          `${change.closed.length} closed`,
          `${change.tasks.length} task changes`,
        ].join(', ');
        out(
          `Report stored for ${change.orchestrator}: ${counts}.${change.notify.length ? ` The owner gets a notification for ${change.notify.length} new decision(s).` : ''}`
        );
        return 0;
      }
      case 'thread':
        return await threadCommand(api, args, flags, {
          out,
          json,
          now,
          readStdin,
          session: senderId(deps.env ?? process.env),
        });
      case 'stop': {
        const agent = await agentByRef(api, args[0]);
        const route = stopRoute(agent);
        if (!route) {
          throw new CliError(
            `${agent.id} runs outside Orkumo; stop it where it runs (PID ${agent.pid ?? 'unknown'}).`
          );
        }
        await api('POST', route);
        out(`Stopped ${agent.id} (${agent.name || agent.harness}).`);
        return 0;
      }
      case 'handoff-reset': {
        if (args.length) throw usage('handoff-reset takes no arguments.');
        const env = deps.env ?? process.env;
        const pane = handoffResetPane(flags.pane, env);
        if (!pane) {
          throw usage(
            'handoff-reset needs a pane: pass --pane <id>, or run it inside an Orkumo pane (ORKUMO_PANE_ID) or a background job (CLAUDE_JOB_DIR).'
          );
        }
        const trigger = flags.auto ? 'auto' : 'manual';
        const body = { trigger };
        // The caller's session: the server refuses it when it is not the session of that pane
        // (a child session that inherits the pane id must not reset the pane of its parent).
        if (flags.session) body.session = String(flags.session);
        // Ask first (the GET is not on the agent budget): a running job needs no POST.
        let running = null;
        try {
          const state = await api('GET', `/agents/panes/${enc(pane)}/handoff-reset`);
          running = state?.job?.active ? state.job : null;
        } catch {
          running = null; // the GET is only a hint; the POST decides
        }
        if (running) {
          // A child session that only inherited the pane id is not the owner of that job: exit 2,
          // so its compaction runs (exit 3 would block it and wait for the parent's job).
          const session = body.session;
          if (session && ![running.oldSessionId, running.newSessionId].includes(session)) {
            throw new CliError(`Caller session ${session} is not the session of pane ${pane}.`, 2);
          }
          throw new CliError(
            `Handoff + Reset already runs in ${pane} (phase ${running.phase}).`,
            3
          );
        }
        let data;
        try {
          data = await api('POST', `/agents/panes/${enc(pane)}/handoff-reset`, body);
        } catch (error) {
          // 409 = a job is already running, 400/404 = the pane cannot be reset: own exit codes
          if (error instanceof CliError && error.status) {
            const code =
              error.status === 409 ? 3 : error.status === 400 || error.status === 404 ? 2 : 1;
            throw new CliError(error.message, code);
          }
          throw error;
        }
        const job = data?.job ?? null;
        if (flags.json) return json(job);
        out(
          `Handoff + Reset started in ${pane} (${trigger}): phase ${job?.phase ?? 'writing'}, job ${job?.resetId ?? '?'}.`
        );
        return 0;
      }
      case 'projects': {
        const data = await api('GET', '/orchestrator/projects');
        if (flags.json) return json(data);
        if (!data.projects.length) {
          const owner = config.owner[0].toUpperCase() + config.owner.slice(1);
          out(`No projects. ${owner} adds project directories in Orkumo's settings.`);
          return 0;
        }
        out(
          data.projects
            .map(
              (p) =>
                `${p.name}  ${p.path}${p.agents ? `  (${p.agents} agent${p.agents === 1 ? '' : 's'})` : ''}`
            )
            .join('\n')
        );
        return 0;
      }
      default:
        throw usage(`Unknown command "${command}".`);
    }
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    err(`orkumo: ${error.message}`);
    return error.code;
  }
}

const self = fileURLToPath(import.meta.url);
const invoked = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(self);
  } catch {
    return false;
  }
})();
if (invoked) {
  run(process.argv.slice(2), { scriptDir: path.dirname(self) }).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`orkumo: ${error.stack || error.message}\n`);
      process.exitCode = 1;
    }
  );
}
