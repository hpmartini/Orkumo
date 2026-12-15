/**
 * Global search (Cmd+K): one in-memory index over the agent world, read-only.
 *
 * Sources (each a `{ id, label, collect }` entry of SOURCES; more can be appended later, e.g.
 * source code or the filesystem, which this first version deliberately leaves out):
 * - sessions     Orkumo's session rows (`agentService.currentSessions()`), passed in
 * - agents       agent definitions: ~/.claude/agents/*.md, ~/.omp/agent/agents/*.md, ~/.codex/agents/*.toml
 * - transcripts  "Verläufe": session transcripts of Claude Code, Codex, omp and pi, only the typed
 *                prompts and the assistant's prose (never tool calls or tool results: code, secrets)
 * - cockpit      Cockpit entries of the Postfach DB (`cockpit_eintrag`, opened readOnly)
 * - history      prompt histories: ~/.claude/history.jsonl, ~/.codex/history.jsonl, omp history.db
 * - memories     Claude Code memories: ~/.claude/projects/<slug>/memory/*.md
 * - agentFiles   files attached to agent prompts (`agentFiles.js`), text types only (.md, .txt)
 *
 * Every root comes from `searchRoots(env)`: ORKUMO_SEARCH_HOME replaces the home folder for all of
 * them (the e2e and the preview point it at a bounded copy), POSTFACH_DB and the agent-files dir
 * as elsewhere. The index is incremental: a file is re-read only when its size or mtime changed.
 * Nothing is written, nothing leaves the machine; dotfiles (`.env*`) and keys are never read.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';

const BODY_MAX = 1200; // chars kept per indexed text
const MAX_FILE_BYTES = 8 * 1024 * 1024; // a longer transcript is read from its tail
const TRANSCRIPT_FILES = 300; // newest transcript files per harness
const TRANSCRIPT_DAYS = 90;
const DOCS_PER_TURN = 1000; // docs prepared before other work gets a turn
const HISTORY_ROWS = 5000; // newest prompts per history
const MESSAGES_PER_FILE = 400; // newest prompts + replies per transcript
const TEXT_EXT = new Set(['.md', '.markdown', '.txt']);
const SECRET_NAME = /^\.|\.(pem|key|p12|pfx|crt|cer|der|kdbx)$/i;

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v : '');
const oneLine = (s, n) => str(s).replace(/\s+/g, ' ').trim().slice(0, n);

/** Every root the sources read, from env (tests, e2e and the preview inject a bounded copy) */
export function searchRoots(env = process.env, { agentFilesDir = null } = {}) {
  const home = env.ORKUMO_SEARCH_HOME || os.homedir();
  const state = env.ORKUMO_SEARCH_HOME
    ? path.join(home, '.local', 'state')
    : env.XDG_STATE_HOME || path.join(home, '.local', 'state');
  return {
    claude: path.join(home, '.claude'),
    codex: path.join(home, '.codex'),
    omp: path.join(home, '.omp', 'agent'),
    pi: path.join(home, '.pi', 'agent'),
    postfachDb:
      (!env.ORKUMO_SEARCH_HOME && env.POSTFACH_DB) || path.join(state, 'postfach', 'postfach.db'),
    agentFiles: env.ORKUMO_SEARCH_AGENT_FILES || agentFilesDir,
  };
}

// ---------------------------------------------------------------------------
// File helpers (read-only, never follow into dotfiles)
// ---------------------------------------------------------------------------

const entries = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};
const statOf = (file) => {
  try {
    const s = fs.statSync(file);
    return s.isFile() ? s : null;
  } catch {
    return null;
  }
};
/** Files directly in `dir` matching `test(name)`; dotfiles and key/cert files never */
const filesIn = (dir, test) =>
  entries(dir)
    .filter((e) => e.isFile() && !SECRET_NAME.test(e.name) && test(e.name))
    .map((e) => path.join(dir, e.name));
const subdirs = (dir) =>
  entries(dir)
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => path.join(dir, e.name));

/** Whole text, or the last MAX_FILE_BYTES of a longer file (its first, cut line dropped) */
function readTail(file, size) {
  if (size <= MAX_FILE_BYTES) return fs.readFileSync(file, 'utf8');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(MAX_FILE_BYTES);
    fs.readSync(fd, buf, 0, MAX_FILE_BYTES, size - MAX_FILE_BYTES);
    const text = buf.toString('utf8');
    return text.slice(text.indexOf('\n') + 1);
  } finally {
    fs.closeSync(fd);
  }
}

/** `readTail` without blocking the event loop (btwStore reads history.jsonl while serving) */
export async function readTailAsync(file, size) {
  if (size <= MAX_FILE_BYTES) return fs.promises.readFile(file, 'utf8');
  const fh = await fs.promises.open(file, 'r');
  try {
    const buf = Buffer.alloc(MAX_FILE_BYTES);
    await fh.read(buf, 0, MAX_FILE_BYTES, size - MAX_FILE_BYTES);
    const text = buf.toString('utf8');
    return text.slice(text.indexOf('\n') + 1);
  } finally {
    await fh.close();
  }
}
export const jsonLines = (text) => {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line);
      if (isObj(v)) out.push(v);
    } catch {
      /* a half-written last line */
    }
  }
  return out;
};
const textBlocks = (content) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content
          .filter(
            (c) =>
              isObj(c) && (c.type === 'text' || c.type === 'input_text' || c.type === 'output_text')
          )
          .map((c) => str(c.text))
          .join('\n')
      : '';
/** Injected harness context (system reminders, AGENTS.md, environment, slash-command wrappers) is not a prompt */
const isInjected = (text) => /^\s*(<[a-z_-]+[\s>]|# AGENTS\.md|Caveat:)/i.test(text);
const parseTs = (v) => {
  const t = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(str(v));
  return Number.isFinite(t) ? t : null;
};

// ---------------------------------------------------------------------------
// Transcript readers: prompts and prose only
// ---------------------------------------------------------------------------

/** One transcript → `{ title, cwd, sessionId, messages: [{ role, text, ts }] }` */
export function transcriptMessages(harness, text) {
  const out = { title: null, cwd: null, sessionId: null, messages: [] };
  const push = (role, raw, ts) => {
    const t = str(raw).trim();
    if (!t || (role === 'user' && isInjected(t))) return;
    out.messages.push({ role, text: t.slice(0, BODY_MAX), ts: parseTs(ts) });
  };
  for (const rec of jsonLines(text)) {
    if (harness === 'claude') {
      if (rec.type === 'ai-title' && rec.aiTitle) out.title = oneLine(rec.aiTitle, 160);
      if (!out.cwd && rec.cwd) out.cwd = str(rec.cwd);
      if (!out.sessionId && rec.sessionId) out.sessionId = str(rec.sessionId);
      if (rec.isMeta || rec.isSidechain || !isObj(rec.message)) continue;
      if (rec.type === 'user' || rec.type === 'assistant')
        push(rec.type, textBlocks(rec.message.content), rec.timestamp);
    } else if (harness === 'codex') {
      const p = isObj(rec.payload) ? rec.payload : null;
      if (!p) continue;
      if (rec.type === 'session_meta') {
        out.cwd = str(p.cwd) || out.cwd;
        out.sessionId = str(p.id) || out.sessionId;
      }
      if (
        rec.type === 'response_item' &&
        p.type === 'message' &&
        (p.role === 'user' || p.role === 'assistant')
      )
        push(p.role, textBlocks(p.content), rec.timestamp);
    } else {
      // omp / pi
      if (rec.type === 'session') {
        out.cwd = str(rec.cwd) || out.cwd;
        out.sessionId = str(rec.id) || out.sessionId;
        if (rec.title) out.title = oneLine(rec.title, 160);
      }
      const msg = rec.type === 'message' && isObj(rec.message) ? rec.message : null;
      if (msg && (msg.role === 'user' || msg.role === 'assistant'))
        push(msg.role, textBlocks(msg.content), rec.timestamp);
    }
  }
  out.messages = out.messages.slice(-MESSAGES_PER_FILE);
  return out;
}

/** Transcript files per harness, newest first, within the time window */
function transcriptFiles(roots, now) {
  const since = now - TRANSCRIPT_DAYS * 86400e3;
  const walk = (dir, depth, out) => {
    for (const e of entries(dir)) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth > 0 && !e.name.startsWith('.')) walk(p, depth - 1, out);
      else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
    }
    return out;
  };
  const pick = (files) =>
    files
      .map((file) => ({ file, stat: statOf(file) }))
      .filter((f) => f.stat && f.stat.mtimeMs >= since)
      .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)
      .slice(0, TRANSCRIPT_FILES);
  return {
    // top-level <slug>/<uuid>.jsonl only: sub-agent transcripts live one folder deeper
    claude: pick(
      subdirs(path.join(roots.claude, 'projects')).flatMap((d) =>
        filesIn(d, (n) => n.endsWith('.jsonl'))
      )
    ),
    codex: pick(walk(path.join(roots.codex, 'sessions'), 3, [])),
    omp: pick(walk(path.join(roots.omp, 'sessions'), 1, [])),
    pi: pick(walk(path.join(roots.pi, 'sessions'), 1, [])),
  };
}

const HARNESS_LABEL = { claude: 'Claude Code', codex: 'Codex', omp: 'omp', pi: 'pi' };
const projectName = (cwd) => (cwd ? path.basename(cwd) : null);

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

/** Per-file cache: `file → { key, docs }`, re-read only when size or mtime moved */
function cached(cache, file, stat, build) {
  const key = `${stat.size}:${stat.mtimeMs}`;
  const hit = cache.get(file);
  if (hit && hit.key === key) {
    cache.set(file, hit); // keeps it in this round's cache (see refresh)
    return hit.docs;
  }
  let docs = [];
  try {
    docs = build();
  } catch {
    docs = [];
  }
  cache.set(file, { key, docs });
  return docs;
}

const transcriptsSource = {
  id: 'transcripts',
  label: 'Transcripts',
  async collect({ roots, cache, now }) {
    const docs = [];
    for (const [harness, files] of Object.entries(transcriptFiles(roots, now))) {
      for (const { file, stat } of files) {
        await nextTurn();
        docs.push(
          ...cached(cache, file, stat, () => {
            const t = transcriptMessages(harness, readTail(file, stat.size));
            const sessionId = t.sessionId || path.basename(file, '.jsonl');
            const title =
              t.title || oneLine(t.messages.find((m) => m.role === 'user')?.text, 120) || sessionId;
            return t.messages.map((m, i) => ({
              id: `transcripts:${file}:${i}`,
              title,
              body: m.text,
              context: [
                HARNESS_LABEL[harness],
                projectName(t.cwd),
                m.role === 'user' ? 'Prompt' : 'Reply',
              ]
                .filter(Boolean)
                .join(' · '),
              ts: m.ts ?? stat.mtimeMs,
              ref: { kind: 'session', harness, sessionId, cwd: t.cwd },
            }));
          })
        );
      }
    }
    return docs;
  },
};

const historySource = {
  id: 'history',
  label: 'History',
  collect({ roots, cache }) {
    const docs = [];
    const jsonlHistory = (harness, file, map) => {
      const stat = statOf(file);
      if (!stat) return;
      docs.push(
        ...cached(cache, file, stat, () =>
          jsonLines(readTail(file, stat.size))
            .slice(-HISTORY_ROWS)
            .map(map)
            .filter((d) => d && d.body.trim() && !isInjected(d.body))
            .map((d, i) => ({ id: `history:${harness}:${i}`, ...d }))
        )
      );
    };
    jsonlHistory('claude', path.join(roots.claude, 'history.jsonl'), (r) => ({
      title: oneLine(r.display, 120),
      body: str(r.display).slice(0, BODY_MAX),
      context: ['Claude Code', projectName(str(r.project))].filter(Boolean).join(' · '),
      ts: parseTs(r.timestamp),
      ref: { kind: 'prompt', harness: 'claude', cwd: str(r.project) || null },
    }));
    jsonlHistory('codex', path.join(roots.codex, 'history.jsonl'), (r) => ({
      title: oneLine(r.text, 120),
      body: str(r.text).slice(0, BODY_MAX),
      context: 'Codex',
      ts: parseTs(r.ts),
      ref: { kind: 'prompt', harness: 'codex', sessionId: str(r.session_id) || null },
    }));
    const ompDb = path.join(roots.omp, 'history.db');
    const stat = statOf(ompDb);
    if (stat) {
      docs.push(
        ...cached(cache, ompDb, stat, () =>
          withDb(ompDb, (db) =>
            db
              .prepare(
                'SELECT id, prompt, created_at, cwd, session_id FROM history ORDER BY id DESC LIMIT ?'
              )
              .all(HISTORY_ROWS)
              .map((r) => ({
                id: `history:omp:${r.id}`,
                title: oneLine(r.prompt, 120),
                body: str(r.prompt).slice(0, BODY_MAX),
                context: ['omp', projectName(str(r.cwd))].filter(Boolean).join(' · '),
                ts: parseTs(r.created_at),
                ref: {
                  kind: 'prompt',
                  harness: 'omp',
                  sessionId: str(r.session_id) || null,
                  cwd: str(r.cwd) || null,
                },
              }))
          )
        )
      );
    }
    return docs;
  },
};

/** A read-only SQLite handle for one call; a missing table or locked DB yields `[]` */
function withDb(file, fn) {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return fn(db);
  } catch {
    return [];
  } finally {
    db.close();
  }
}

const cockpitSource = {
  id: 'cockpit',
  label: 'Cockpit',
  collect({ roots, cache }) {
    const stat = statOf(roots.postfachDb);
    if (!stat) return [];
    // the WAL holds fresh writes: key the cache on it too
    const wal = statOf(`${roots.postfachDb}-wal`);
    const key = {
      size: stat.size + (wal?.size ?? 0),
      mtimeMs: Math.max(stat.mtimeMs, wal?.mtimeMs ?? 0),
    };
    return cached(cache, roots.postfachDb, key, () =>
      withDb(roots.postfachDb, (db) =>
        db
          .prepare(
            'SELECT id, abschnitt, titel, status, antwort, koerper, geaendert FROM cockpit_eintrag ORDER BY pos'
          )
          .all()
          .map((r) => ({
            id: `cockpit:${r.id}`,
            title: oneLine(r.titel, 160),
            body: [r.koerper, r.antwort].map(str).filter(Boolean).join('\n').slice(0, BODY_MAX),
            context: [r.id, r.abschnitt, r.status].map(str).filter(Boolean).join(' · '),
            ts: parseTs(r.geaendert),
            ref: { kind: 'cockpit', entry: str(r.id) },
          }))
      )
    );
  },
};

/** Markdown/text files of one folder as docs: title = first heading or `name:` line, else file name */
async function textFileDocs(cache, source, files, context) {
  const docs = [];
  for (const file of files) {
    await nextTurn();
    const stat = statOf(file);
    if (!stat || stat.size > MAX_FILE_BYTES) continue;
    docs.push(
      ...cached(cache, file, stat, () => {
        const text = fs.readFileSync(file, 'utf8');
        const name =
          /^name:\s*["']?(.+?)["']?\s*$/m.exec(text)?.[1] ||
          /^#\s+(.+)$/m.exec(text)?.[1] ||
          path.basename(file).replace(/\.[^.]+$/, '');
        const description = /^description:\s*["']?(.+?)["']?\s*$/m.exec(text)?.[1];
        return [
          {
            id: `${source}:${file}`,
            title: oneLine(name, 160),
            body: [description, text]
              .filter(Boolean)
              .join('\n')
              .slice(0, BODY_MAX * 4),
            context: context(file),
            ts: stat.mtimeMs,
            ref: { kind: source, name: path.basename(file) },
          },
        ];
      })
    );
  }
  return docs;
}

const memoriesSource = {
  id: 'memories',
  label: 'Memories',
  collect({ roots, cache }) {
    const files = subdirs(path.join(roots.claude, 'projects')).flatMap((d) =>
      filesIn(path.join(d, 'memory'), (n) => n.endsWith('.md'))
    );
    return textFileDocs(cache, 'memories', files, (f) =>
      [
        'Claude Code',
        path.basename(path.dirname(path.dirname(f))).replace(/^-Users-[^-]+-/, ''),
      ].join(' · ')
    );
  },
};

const agentsSource = {
  id: 'agents',
  label: 'Agents',
  async collect({ roots, cache }) {
    return [
      ...(await textFileDocs(
        cache,
        'agents',
        filesIn(path.join(roots.claude, 'agents'), (n) => n.endsWith('.md')),
        () => 'Claude Code'
      )),
      ...(await textFileDocs(
        cache,
        'agents',
        filesIn(path.join(roots.omp, 'agents'), (n) => n.endsWith('.md')),
        () => 'omp'
      )),
      ...(await textFileDocs(
        cache,
        'agents',
        filesIn(path.join(roots.codex, 'agents'), (n) => n.endsWith('.toml')),
        () => 'Codex'
      )),
    ];
  },
};

const agentFilesSource = {
  id: 'agentFiles',
  label: 'Agent files',
  collect({ roots, cache }) {
    if (!roots.agentFiles) return [];
    const files = subdirs(roots.agentFiles).flatMap((d) =>
      filesIn(d, (n) => TEXT_EXT.has(path.extname(n).toLowerCase()))
    );
    return textFileDocs(cache, 'agentFiles', files, (f) => `Attachment · ${path.basename(f)}`);
  },
};

const sessionsSource = {
  id: 'sessions',
  label: 'Sessions',
  collect({ sessions }) {
    return (Array.isArray(sessions) ? sessions : []).filter(isObj).map((s, i) => {
      const sessionId = str(s.sessionId) || str(s.id) || null;
      return {
        id: `sessions:${sessionId || i}`,
        title: oneLine(s.name || s.title || s.firstPrompt || sessionId, 160),
        body: [s.name, s.title, s.firstPrompt, s.cwd, s.branch, sessionId]
          .map(str)
          .filter(Boolean)
          .join('\n'),
        context: [
          HARNESS_LABEL[s.harness] || s.harness || 'Claude Code',
          projectName(str(s.cwd)),
          s.state,
        ]
          .map(str)
          .filter(Boolean)
          .join(' · '),
        ts: parseTs(s.lastActivity ?? s.updatedAt),
        ref: {
          kind: 'session',
          harness: str(s.harness) || 'claude',
          sessionId,
          // The live row's own id: what /agents?attach= expects to bring the pane up
          attachId: str(s.id) || null,
          cwd: str(s.cwd) || null,
        },
      };
    });
  },
};

/** The registry. Source code and the filesystem are not in it (first version); they join as entries here */
export const SOURCES = Object.freeze([
  sessionsSource,
  agentsSource,
  transcriptsSource,
  cockpitSource,
  historySource,
  memoriesSource,
  agentFilesSource,
]);

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/** Subsequence match of `needle` in `hay` (both lower case): matched indices or null */
export function subsequence(needle, hay) {
  const idx = [];
  let j = 0;
  for (let i = 0; i < hay.length && j < needle.length; i++)
    if (hay[i] === needle[j]) (idx.push(i), j++);
  return j === needle.length ? idx : null;
}

const tokensOf = (q) => str(q).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);

function snippet(body, lower, at, len) {
  const start = Math.max(0, at - 60);
  const text = body.slice(start, at + len + 140).replace(/\s+/g, ' ');
  return (start > 0 ? '…' : '') + text;
}

/**
 * Score one doc for the query tokens: every token has to hit (substring in title or body),
 * else the whole query may hit the title as a fuzzy subsequence (typos of order: `glbsu` → global search).
 */
export function scoreDoc(doc, tokens, joined) {
  const title = doc._title;
  const body = doc._body;
  let score = 0;
  let firstBody = -1;
  let firstLen = 0;
  const titleHits = [];
  for (const t of tokens) {
    const ti = title.indexOf(t);
    if (ti >= 0) {
      score += ti === 0 ? 30 : 20;
      for (let k = 0; k < t.length; k++) titleHits.push(ti + k);
      continue;
    }
    const bi = body.indexOf(t);
    if (bi < 0) {
      score = -1;
      break;
    }
    score += 8;
    if (firstBody < 0) ((firstBody = bi), (firstLen = t.length));
  }
  if (score >= 0) return { score, titleHits, firstBody, firstLen };
  const fuzzy = joined.length >= 3 ? subsequence(joined, title) : null;
  if (!fuzzy) return null;
  const span = fuzzy[fuzzy.length - 1] - fuzzy[0] + 1;
  // Letters scattered over a long title (a transcript's first prompt) are noise, not a typo
  if (span > joined.length * 2) return null;
  return {
    score: Math.max(1, 12 - (span - joined.length)),
    titleHits: fuzzy,
    firstBody: -1,
    firstLen: 0,
  };
}

// ---------------------------------------------------------------------------
// Index
// ---------------------------------------------------------------------------

/**
 * `createSearchIndex({ roots, sessions })` → `{ refresh(), search(q, opts), stats() }`.
 * `sessions` is a function returning the current session rows. `refresh()` re-reads only what changed.
 */
export function createSearchIndex({
  roots,
  sessions = () => [],
  sources = SOURCES,
  now = Date.now,
} = {}) {
  const caches = new Map(sources.map((s) => [s.id, new Map()]));
  let docs = [];
  let builtAt = 0;
  let building = null;

  async function refresh() {
    if (building) return building;
    building = (async () => {
      const rows = await Promise.resolve(sessions()).catch(() => []);
      const next = [];
      const counts = {};
      for (const source of sources) {
        let got = [];
        // Each round starts an empty cache that reads through to the last one, so files that are
        // gone or left the window drop out instead of piling up over a long uptime.
        const prev = caches.get(source.id);
        const fresh = new Map();
        const cache = { get: (file) => prev.get(file), set: (file, v) => fresh.set(file, v) };
        try {
          got = await source.collect({ roots, cache, sessions: rows, now: now() });
          caches.set(source.id, fresh);
        } catch {
          got = [];
        }
        counts[source.id] = got.length;
        for (const [i, d] of got.entries()) {
          if (i % DOCS_PER_TURN === 0) await nextTurn();
          if (!d._title) {
            d.source = source.id;
            d._title = str(d.title).toLowerCase();
            d._body = str(d.body).toLowerCase();
          }
          next.push(d);
        }
      }
      docs = next;
      builtAt = now();
      lastCounts = counts;
    })().finally(() => {
      building = null;
    });
    return building;
  }
  let lastCounts = {};

  /** Ranked hits, at most `perSource` per source, `limit` overall; `sources` filters by id */
  function search(q, { sources: only = null, limit = 60, perSource = 12 } = {}) {
    const tokens = tokensOf(q);
    if (!tokens.length) return [];
    const joined = tokens.join('');
    const allow = only && only.length ? new Set(only) : null;
    const hits = [];
    for (const d of docs) {
      if (allow && !allow.has(d.source)) continue;
      const m = scoreDoc(d, tokens, joined);
      if (!m) continue;
      const age = d.ts ? (now() - d.ts) / 86400e3 : 365;
      hits.push({ d, m, score: m.score + Math.max(0, 10 - age / 7) });
    }
    hits.sort((a, b) => b.score - a.score);
    const per = new Map();
    const out = [];
    for (const { d, m, score } of hits) {
      const n = per.get(d.source) ?? 0;
      if (n >= perSource) continue;
      per.set(d.source, n + 1);
      out.push({
        id: d.id,
        source: d.source,
        title: d.title,
        titleHits: m.titleHits,
        context: d.context,
        snippet:
          m.firstBody >= 0
            ? snippet(d.body, d._body, m.firstBody, m.firstLen)
            : oneLine(d.body, 200),
        preview: str(d.body).slice(0, BODY_MAX),
        ts: d.ts,
        ref: d.ref,
        score: Math.round(score * 10) / 10,
      });
      if (out.length >= limit) break;
    }
    return out;
  }

  return {
    refresh,
    search,
    stats: () => ({
      docs: docs.length,
      cachedFiles: [...caches.values()].reduce((n, c) => n + c.size, 0),
      builtAt,
      counts: lastCounts,
      sources: sources.map((s) => ({ id: s.id, label: s.label })),
    }),
  };
}
