/**
 * Agent map (graphical agent overview): who works for the user, per machine (node).
 * Coordinator (role general-director) → domain orchestrators (<domain>-orchestrator) → workers → sub-agents.
 *
 * Sources, all read-only:
 * - session rows of `/api/agents` (claude --bg / interactive jobs)
 * - the Postfach DB of `mw postfach` (SQLite, opened readOnly; never written, no schema change)
 * - role locks of `mw start --rolle` (`<mw state>/rollen/<role>` = job id of the last start)
 * - running `mw start` workers (`claude -p --session-id`): POSTFACH_ICH / POSTFACH_AUFTRAGGEBER of their process env
 * - Claude Code sub-agents of a worker session (`~/.claude/projects/<slug>/<sid>/subagents/*.meta.json`)
 * Unknown values stay null; the client shows them as "unknown".
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const WINDOW_MS = 24 * 60 * 60 * 1000; // ended workers stay on the map for 24 h
const UP = new Set(['STATUS', 'BLOCKER', 'FERTIG']); // reports from a worker to the one who gave the job
const ADDRESS = /^[A-Za-z0-9._@:-]{1,80}$/;
const ROLE_RE = /\b([a-z0-9]+-(?:orchestrator|director))\b/;
const COORDINATOR_ROLE = 'general-director';
// Domains of the mw role model when its role folder is not there yet
export const DEFAULT_DOMAIN_ROLES = [
  'website-orchestrator',
  'app-orchestrator',
  'main-orchestrator',
];
const STALE_MS = 30 * 60 * 1000; // shortcut: a sub-agent silent for 30 min shows state unknown (aborts leave no end marker); drop once Claude Code writes one

const stateDir = (env = process.env) =>
  env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state');

/** Same resolution as `mw postfach` (POSTFACH_DB, else $XDG_STATE_HOME/postfach/postfach.db) */
export function postfachPath(env = process.env) {
  return env.POSTFACH_DB || path.join(stateDir(env), 'postfach', 'postfach.db');
}

/** Same resolution as `mw` config (MW_STATE_DIR, else $XDG_STATE_HOME/mw) */
export function mwStateDir(env = process.env) {
  return env.MW_STATE_DIR || path.join(stateDir(env), 'mw');
}

// ---------------------------------------------------------------------------
// Readers (I/O)
// ---------------------------------------------------------------------------

/** The Postfach DB as a read-only handle: SQLite refuses every write on it (AC-5) */
export function openPostfach(dbPath) {
  // getBuiltinModule: no static import, so Vite/vitest never try to bundle it and Node 20 starts without it
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  return new DatabaseSync(dbPath, { readOnly: true });
}

/** Messages since `since` (ISO) from the Postfach DB, read-only. Missing DB → `[]`, never created. */
export async function readPostfach(dbPath = postfachPath(), { since } = {}) {
  if (!fs.existsSync(dbPath)) return { messages: [], status: 'missing' };
  const db = openPostfach(dbPath);
  try {
    const rows = db
      .prepare('SELECT id, ts, von, an, typ, thema FROM nachricht WHERE ts >= ? ORDER BY id')
      .all(since ?? '');
    return { messages: rows.map((r) => ({ ...r })), status: 'ok' };
  } finally {
    db.close();
  }
}

/**
 * Messages to `addresses` with a topic (`thema`) since `since` (ISO), with their text: what an
 * orchestrator's topic threads show (threadTopics `syncPostfachTopics`). Read-only; missing DB → `[]`
 */
export function readPostfachTopics(dbPath = postfachPath(), { addresses = [], since = '' } = {}) {
  const to = [...new Set(addresses.filter(Boolean))];
  if (!to.length || !fs.existsSync(dbPath)) return [];
  const db = openPostfach(dbPath);
  try {
    return db
      .prepare(
        `SELECT id, ts, von, an, typ, thema, substr(text, 1, 4000) AS text FROM nachricht
         WHERE an IN (${to.map(() => '?').join(',')}) AND thema != '' AND ts >= ? ORDER BY id`
      )
      .all(...to, since)
      .map((r) => ({ ...r }));
  } finally {
    db.close();
  }
}

/** Domain roles: the role files of `mw start --rolle` (MW_ROLLEN, else ~/MAGOS/system/agenten/rollen), else the role model's default */
export function readDomainRoles(env = process.env) {
  const dir = env.MW_ROLLEN || path.join(os.homedir(), 'MAGOS', 'system', 'agenten', 'rollen');
  try {
    const roles = fs
      .readdirSync(dir)
      .map((f) => f.replace(/\.md$/, ''))
      .filter((r) => /^[a-z0-9]+-orchestrator$/.test(r));
    // template order website · app · main, further domains after them by name (readdir sorts by name only)
    const rank = (r) => DEFAULT_DOMAIN_ROLES.indexOf(r) + 1 || Infinity;
    if (roles.length) return roles.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  } catch {
    // folder not there (role model not merged yet)
  }
  return DEFAULT_DOMAIN_ROLES;
}

/** Role locks of `mw start --rolle`: { role: jobId } */
export function readRoleLocks(dir = path.join(mwStateDir(), 'rollen')) {
  const out = {};
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return out;
  }
  for (const role of names) {
    try {
      const id = fs.readFileSync(path.join(dir, role), 'utf8').trim();
      if (ADDRESS.test(id)) out[role] = id;
    } catch {
      // unreadable lock: role falls back to the session name
    }
  }
  return out;
}

/** Parse `ps -E -ww -o pid=,lstart=,command=` lines of `claude -p --session-id` processes */
export function parseWorkerProcesses(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/);
    if (!m || !/\bclaude\b.*\s-p\s/.test(m[3])) continue;
    const sid = m[3].match(/--session-id\s+([0-9a-f-]{36})/)?.[1];
    if (!sid) continue;
    // only these two variables are read; last match = the env block `ps -E` appends after the arguments (a prompt can't fake it)
    const last = (re) => [...m[3].matchAll(re)].at(-1)?.[1];
    const name = last(/(?:^|\s)POSTFACH_ICH=(\S+)/g);
    const parent = last(/(?:^|\s)POSTFACH_AUFTRAGGEBER=(\S+)/g);
    const startedAt = Date.parse(m[2]);
    out.push({
      pid: Number(m[1]),
      sessionId: sid,
      name: name && ADDRESS.test(name) ? name : null,
      parent: parent && ADDRESS.test(parent) ? parent : null,
      startedAt: Number.isFinite(startedAt) ? startedAt : null,
    });
  }
  return out;
}

/** Running `mw start` workers (claude -p). shortcut: process env via `ps -E` works on macOS only; Linux would need /proc/<pid>/environ */
export async function readWorkerProcesses() {
  if (process.platform !== 'darwin') return null;
  // C locale: `lstart` is parsed as `Wed Dec  9 …`, a German locale would print `Mi.  9 Dez.`
  const opts = { maxBuffer: 8 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } };
  const { stdout: list } = await execFileAsync('ps', ['-axo', 'pid=,command='], opts);
  const pids = list
    .split('\n')
    .filter((l) => /\bclaude\b.*\s-p\s.*--session-id\s/.test(l))
    .map((l) => l.trim().split(/\s+/)[0])
    .filter((p) => /^\d+$/.test(p));
  if (!pids.length) return [];
  const { stdout } = await execFileAsync(
    'ps',
    ['-E', '-ww', '-o', 'pid=,lstart=,command=', '-p', pids.join(',')],
    opts
  ).catch(() => ({ stdout: '' }));
  return parseWorkerProcesses(stdout);
}

const readEdge = (file, fromEnd, bytes = 16384) => {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(bytes, size);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, fromEnd ? size - len : 0);
    return buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
};

const firstTimestamp = (text) => {
  for (const line of text.split('\n')) {
    try {
      const ts = Date.parse(JSON.parse(line).timestamp);
      if (Number.isFinite(ts)) return ts;
    } catch {
      // partial line
    }
  }
  return null;
};

/** A sub-agent ended: it handed back (SubagentHandback) or its last assistant turn ended (end_turn) */
export const endedTurn = (tail) => {
  if (tail.includes('"name":"SubagentHandback"')) return true;
  const lines = tail.trim().split('\n').reverse();
  for (const line of lines) {
    try {
      const e = JSON.parse(line);
      if (e.type === 'assistant') return e.message?.stop_reason === 'end_turn';
    } catch {
      // partial first line of the tail
    }
  }
  return false;
};

/** Claude Code sub-agents of the given session ids, from `<projects>/<slug>/<sid>/subagents/` */
export function readSubagents(
  sessionIds,
  projectsDir = path.join(os.homedir(), '.claude', 'projects')
) {
  const out = {};
  if (!sessionIds.length) return out;
  let slugs = [];
  try {
    slugs = fs.readdirSync(projectsDir);
  } catch {
    return out;
  }
  for (const sid of sessionIds) {
    for (const slug of slugs) {
      const dir = path.join(projectsDir, slug, sid, 'subagents');
      let files;
      try {
        files = fs.readdirSync(dir);
      } catch {
        continue;
      }
      for (const f of files.filter((n) => n.endsWith('.meta.json'))) {
        try {
          const meta = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
          const jsonl = path.join(dir, f.replace(/\.meta\.json$/, '.jsonl'));
          const exists = fs.existsSync(jsonl);
          const stat = exists ? fs.statSync(jsonl) : fs.statSync(path.join(dir, f));
          (out[sid] ??= []).push({
            id: f.replace(/^agent-|\.meta\.json$/g, ''),
            description: typeof meta.description === 'string' ? meta.description : null,
            agentType: typeof meta.agentType === 'string' ? meta.agentType : null,
            startedAt: exists ? firstTimestamp(readEdge(jsonl, false)) : null,
            updatedAt: stat.mtimeMs,
            ended: exists ? endedTurn(readEdge(jsonl, true)) : false,
          });
        } catch {
          // unreadable sub-agent: left out
        }
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Derivation (pure)
// ---------------------------------------------------------------------------

/** Role of a session: lock file > start name (--name) > current name > "Rolle: x" in its first prompt */
export function sessionRole(session, locks = {}) {
  for (const [role, id] of Object.entries(locks)) if (id === session.id) return role;
  const flags = Array.isArray(session.respawnFlags) ? session.respawnFlags : [];
  const startName = flags[flags.indexOf('--name') + 1];
  for (const text of [flags.includes('--name') ? startName : null, session.name]) {
    const m = typeof text === 'string' && text.toLowerCase().match(ROLE_RE);
    if (m) return m[1];
  }
  const m = typeof session.intent === 'string' && session.intent.match(/Rolle:\s*([a-z0-9-]+)/);
  return m && ROLE_RE.test(m[1]) ? m[1] : null;
}

/** Card state from a session row (`working` | `blocked` | `done`), null when unknown */
export function sessionState(session) {
  const s = session.state;
  if (s === 'working') return 'working';
  if (s === 'blocked') return 'blocked';
  if (s === 'done' || s === 'failed' || s === 'stopped') return 'done';
  if (session.displayState === 'working') return 'working';
  return null;
}

const ENDED = new Set(['done', 'failed', 'stopped']);
const isLive = (session) => !ENDED.has(session.state);

/** What a session works on by its own account: Claude Code's activity line (without the sender tag of a relayed message), else its last result */
export function sessionTopic(session) {
  const own = (v) =>
    typeof v === 'string'
      ? v
          .replace(/^\[from [^\]]*\]\s*/, '')
          .trim()
          .slice(0, 160)
      : '';
  return own(session.detail) || own(session.result) || null;
}

const sessionCard = (session, role, now) => ({
  key: `session:${session.id}`,
  kind: 'session',
  id: session.id,
  name: session.name || null,
  role,
  state: sessionState(session),
  topic: null,
  startedAt: session.startedAt ?? null,
  endedAt: isLive(session) ? null : (session.updatedAt ?? null),
  updatedAt: session.updatedAt ?? null,
  attachId: session.id,
  noPaneReason: null,
  now,
});

/**
 * Build the map. `sessions` = `/api/agents` rows, `messages` = Postfach rows (id, ts, von, an, typ, thema),
 * `processes` = running `claude -p` workers, `subagents` = { sessionId: [...] }.
 */
export function buildHierarchy({
  sessions = [],
  messages = [],
  processes = [],
  subagents = {},
  locks = {},
  domainRoles = DEFAULT_DOMAIN_ROLES,
  now = Date.now(),
  host = os.hostname(),
  sources = {},
}) {
  const roleOf = new Map(); // address (job id) → role
  const byRole = new Map(); // role → sessions
  const sessionById = new Map();
  for (const s of sessions) {
    sessionById.set(s.id, s);
    const role = sessionRole(s, locks);
    if (!role) continue;
    roleOf.set(s.id, role);
    if (!byRole.has(role)) byRole.set(role, []);
    byRole.get(role).push(s);
  }
  // one card per role: the role lock's job, else a live session, else the newest
  const pick = (role) => {
    const list = byRole.get(role) ?? [];
    return (
      list.find((s) => s.id === locks[role]) ??
      [...list].sort(
        (a, b) => Number(isLive(b)) - Number(isLive(a)) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
      )[0] ??
      null
    );
  };

  // workers: Postfach addresses that report up to (or got a job from) a role holder, plus live `claude -p` workers
  const workers = new Map(); // lower-case address → worker
  const worker = (address) => {
    const key = address.toLowerCase();
    if (!workers.has(key))
      workers.set(key, {
        address,
        parentRole: null,
        parentAt: '',
        topic: null,
        topicAt: '',
        lastTyp: null,
        lastAt: '',
        firstAt: '',
      });
    return workers.get(key);
  };
  for (const m of messages) {
    let addr = null;
    let parent = null;
    if (UP.has(m.typ) && roleOf.has(m.an) && !roleOf.has(m.von)) [addr, parent] = [m.von, m.an];
    else if (m.typ === 'AUFTRAG' && roleOf.has(m.von) && !roleOf.has(m.an))
      [addr, parent] = [m.an, m.von];
    if (!addr || !ADDRESS.test(addr)) continue;
    const w = worker(addr);
    if (m.ts >= w.parentAt) [w.parentRole, w.parentAt] = [roleOf.get(parent), m.ts];
    if (m.thema && m.thema.toLowerCase() !== addr.toLowerCase() && m.ts >= w.topicAt)
      [w.topic, w.topicAt] = [m.thema, m.ts];
    if (m.von === addr && m.ts >= w.lastAt) [w.lastTyp, w.lastAt] = [m.typ, m.ts];
    if (!w.firstAt || m.ts < w.firstAt) w.firstAt = m.ts;
  }
  for (const p of processes) {
    if (!p.name) continue;
    const w = worker(p.name);
    w.process = p;
    if (p.parent && roleOf.has(p.parent)) w.parentRole = roleOf.get(p.parent);
  }

  const cardOf = (w) => {
    const s = sessionById.get(w.address);
    const p = w.process;
    let card;
    if (s && !roleOf.has(s.id)) {
      card = sessionCard(s, null, now);
      card.name = s.name || w.address;
    } else {
      card = {
        key: `worker:${w.address.toLowerCase()}`,
        kind: p ? 'process' : 'postfach',
        id: w.address,
        name: w.address,
        role: null,
        // without a process the last own report decides; STATUS alone says nothing about the end
        state: p
          ? 'working'
          : w.lastTyp === 'FERTIG'
            ? 'done'
            : w.lastTyp === 'BLOCKER'
              ? 'blocked'
              : null,
        topic: null,
        // no session: the job runs from its first Postfach message (job or report) to its FERTIG
        startedAt: p?.startedAt ?? (w.firstAt ? Date.parse(w.firstAt) : null),
        endedAt: !p && w.lastTyp === 'FERTIG' ? Date.parse(w.lastAt) : null,
        updatedAt: w.lastAt ? Date.parse(w.lastAt) : null,
        attachId: null,
        noPaneReason: p
          ? 'claude -p worker (mw start): no terminal pane'
          : 'no session known for this address',
        now,
      };
    }
    card.topic = w.topic ?? (s ? sessionTopic(s) : null);
    const sids = s ? (s.sessionIds ?? [s.sessionId]).filter(Boolean) : p ? [p.sessionId] : [];
    card.sessionIds = sids;
    const alive = s ? isLive(s) : Boolean(p);
    card.subagents = sids
      .flatMap((sid) => subagents[sid] ?? [])
      .sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
      .map((a) => ({
        key: `sub:${a.id}`,
        kind: 'subagent',
        id: a.id,
        name: a.description || a.agentType || null,
        role: null,
        state: !alive || a.ended ? 'done' : now - a.updatedAt < STALE_MS ? 'working' : null,
        topic: a.agentType,
        startedAt: a.startedAt,
        endedAt: !alive || a.ended ? a.updatedAt : null,
        updatedAt: a.updatedAt,
        attachId: card.attachId,
        noPaneReason: card.attachId ? null : 'sub-agent of a worker without a pane',
        now,
      }));
    return card;
  };

  const recent = (w) => {
    if (w.process) return true;
    const s = sessionById.get(w.address);
    if (s && isLive(s)) return true;
    const last = Math.max(Date.parse(w.lastAt || w.parentAt) || 0, s?.updatedAt ?? 0);
    return now - last <= WINDOW_MS;
  };

  // a role holder's Postfach topics are the jobs it hands out (the workers' topics): its own topic is its session's
  const roleCard = (s, role) => ({
    ...sessionCard(s, role, now),
    topic: sessionTopic(s),
  });

  const domains = new Map();
  for (const role of domainRoles) {
    const id = role.replace(/-orchestrator$/, '');
    domains.set(role, { id, label: id, orchestrator: null, workers: [] });
  }
  const unassigned = { id: null, label: 'no domain', orchestrator: null, workers: [] };
  for (const w of workers.values()) {
    if (!w.parentRole || !recent(w)) continue;
    (domains.get(w.parentRole) ?? unassigned).workers.push(cardOf(w));
  }
  const order = { working: 0, blocked: 1, null: 2, done: 3 };
  const domainList = [...domains.entries()]
    .map(([role, d]) => {
      const s = pick(role);
      d.orchestrator = s ? roleCard(s, role) : null;
      d.workers.sort(
        (a, b) => order[a.state] - order[b.state] || (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
      );
      return d;
    })
    .filter((d) => d.orchestrator || d.workers.length);
  if (unassigned.workers.length) domainList.push(unassigned);

  const coord = pick(COORDINATOR_ROLE);
  const node = {
    id: 'Node_0',
    host,
    local: true,
    clusterCoordinator: true,
    coordinator: coord ? roleCard(coord, COORDINATOR_ROLE) : null,
    domains: domainList,
  };
  const empty = !node.coordinator && !domainList.length;
  return { generatedAt: now, nodes: empty ? [] : [node], sources };
}

/** Gather every source (each one may fail on its own) and build the map */
export async function agentHierarchy({
  sessions,
  env = process.env,
  now = Date.now(),
  projectsDir,
} = {}) {
  const sources = {};
  const since = new Date(now - 7 * WINDOW_MS).toISOString();
  const postfach = await readPostfach(postfachPath(env), { since }).catch(() => ({
    messages: [],
    status: 'error', // no message: it can carry local paths
  }));
  sources.postfach = postfach.status;
  const processes =
    (await readWorkerProcesses().then(
      (list) => {
        sources.processes = list ? 'ok' : 'unsupported';
        return list;
      },
      () => {
        sources.processes = 'error';
        return null;
      }
    )) ?? [];
  const locks = readRoleLocks(path.join(mwStateDir(env), 'rollen'));
  const domainRoles = readDomainRoles(env);
  const input = {
    sessions,
    messages: postfach.messages,
    processes,
    locks,
    domainRoles,
    now,
    sources,
  };
  // sub-agents only of the workers on the map: derive once, then read their session folders
  const sids = buildHierarchy(input).nodes.flatMap((n) =>
    n.domains.flatMap((d) => d.workers.flatMap((w) => w.sessionIds))
  );
  return buildHierarchy({ ...input, subagents: readSubagents(sids, projectsDir) });
}
