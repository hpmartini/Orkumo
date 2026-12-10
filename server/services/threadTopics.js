/**
 * Topics of an orchestrator chat (spec docs/specs/threads-themen.md): every new message gets a
 * topic, a new topic opens a thread, a second topic in a thread or two threads on one topic become
 * a suggestion (split / merge) that one click applies and one click takes back. Pure functions
 * over the `topics` part of a thread file; the store (`orchestratorThreads.createThreadStore`)
 * runs them inside one read-change-write.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

/** At or above: the message moves without a click (an unambiguous case, AC-5) */
export const AUTO_ASSIGN_CONFIDENCE = 0.85;
/** At or above (below auto): Orkumo only suggests; below it nothing is suggested */
export const SUGGEST_CONFIDENCE = 0.5;
const UMLAUTS = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' };

/** Stable topic id as handoff files are named: lower case, ASCII, words joined by `-` */
export function slugify(text, max = 48) {
  const slug = String(text ?? '')
    .toLowerCase()
    .replace(/[äöüß]/g, (c) => UMLAUTS[c])
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug.slice(0, max).replace(/-+$/, '');
}

/**
 * What makes two spellings of a topic one topic (case, umlauts, accents, spaces, separators):
 * Postfach `--thema`, thread slugs and handoff file names all compare by it. A topic without
 * letters or digits (emoji) keeps its trimmed text. Stored slugs are never rewritten by it
 */
export const topicKey = (text) => slugify(text) || String(text ?? '').trim();

/** Two topic spellings name the same topic (an empty one never matches) */
export const sameTopic = (a, b) => {
  const k = topicKey(a);
  return k !== '' && k === topicKey(b);
};

const OPS_MAX = 50;

export const emptyTopics = () => ({
  since: null,
  entries: {},
  routes: {},
  merged: {},
  suggestions: [],
  dismissed: [],
  ops: [],
});

/** The topics part of a doc, every field present; fills the doc's own object (one per change) */
export const topicsOf = (doc) => {
  if (!doc) return emptyTopics();
  const filled = emptyTopics();
  doc.topics ??= filled;
  for (const k of Object.keys(filled)) doc.topics[k] ??= filled[k];
  return doc.topics;
};

/**
 * The topic layer of an owner that moved (`/clear`, `/new`) joined with the new owner's: the new
 * one's values win, nothing of the old one is dropped; suggestions are recomputed on the next pass
 */
export function mergeTopics(from, to) {
  const a = { ...emptyTopics(), ...from };
  const b = { ...emptyTopics(), ...to };
  const since = [a.since, b.since].filter((x) => x !== null);
  return {
    since: since.length ? Math.min(...since) : null,
    entries: { ...a.entries, ...b.entries },
    routes: { ...a.routes, ...b.routes },
    merged: { ...a.merged, ...b.merged },
    suggestions: b.suggestions,
    dismissed: [...new Set([...a.dismissed, ...b.dismissed])],
    ops: [...a.ops, ...b.ops].slice(-OPS_MAX),
  };
}

/**
 * Overrides as both routers apply them: the topic layer's automatic routes lose to a move the
 * orchestrator made (`orkumo thread move`), a correction of the user wins over both; merges of
 * either layer count
 */
export function effectiveOverrides(overrides, topics) {
  const auto = {};
  const user = {};
  for (const [key, r] of Object.entries(topics?.routes ?? {}))
    (r.by === 'user' ? user : auto)[key] = r.to;
  return {
    entries: { ...auto, ...overrides.entries, ...user },
    merged: { ...overrides.merged, ...topics?.merged },
  };
}

/** The final thread of `id` along both merge layers */
const finalOf = (id, merged) => {
  const seen = new Set();
  let to = id;
  while (merged[to] && !seen.has(to)) {
    seen.add(to);
    to = merged[to];
  }
  return to;
};

/**
 * The prompt each answer belongs to: the user message before it (keys of routed entries)
 * @param {{ key: string, kind: string }[]} entries
 */
function turnPrompts(entries) {
  const promptOf = new Map();
  let prompt = null;
  for (const e of entries) {
    if (e.kind === 'user') prompt = e.key;
    else if (prompt) promptOf.set(e.key, prompt);
  }
  return promptOf;
}

/** The answers of the turn `key` opened (until the next user message) */
const turnAnswers = (entries, key) => {
  const out = [];
  let inTurn = false;
  for (const e of entries) {
    if (e.kind === 'user') inTurn = e.key === key;
    else if (inTurn) out.push(e.key);
  }
  return out;
};

/**
 * One pass over the routed entries (`routedEntries`: key, kind, text, ts, thread). Marks what it
 * saw and returns the messages the model has to judge. The first pass only sets `since`: history
 * is never classified. `cliEntries`: the orchestrator's own moves (they win, nothing to judge)
 * @returns {{ key: string, text: string, thread: string|null }[]}
 */
export function syncTopics(doc, entries, { now = Date.now(), cliEntries = {} } = {}) {
  const topics = topicsOf(doc);
  doc.topics = topics;
  if (topics.since === null) {
    topics.since = now;
    return [];
  }
  const fresh = entries.filter((e) => e.ts !== null && e.ts >= topics.since);
  const promptOf = turnPrompts(entries);
  const jobs = [];
  for (const e of fresh) {
    if (e.kind === 'answer') {
      // an answer follows its prompt's route (no model), every pass anew: also when the prompt
      // moved later or a step was undone; `turn` marks the route as derived
      const prompt = promptOf.get(e.key);
      const route = prompt && topics.routes[prompt];
      if (cliEntries[e.key]) {
        // the orchestrator's own move wins
      } else if (route)
        topics.routes[e.key] = {
          to: route.to,
          by: route.by === 'user' ? 'user' : 'turn',
          turn: true,
        };
      else if (topics.routes[e.key]?.turn) delete topics.routes[e.key];
      if (!topics.entries[e.key])
        topics.entries[e.key] = { status: 'kept', by: 'turn', thread: e.thread ?? 'main', at: now };
      continue;
    }
    if (topics.entries[e.key]) continue;
    if (cliEntries[e.key]) {
      topics.entries[e.key] = { status: 'fixed', by: 'user', thread: cliEntries[e.key], at: now };
      continue;
    }
    topics.entries[e.key] = {
      status: 'pending',
      by: e.thread ? 'tag' : 'model',
      thread: e.thread ?? 'main',
      at: now,
    };
    jobs.push({ key: e.key, text: e.text, thread: e.thread ?? null });
  }
  return jobs;
}

/**
 * A thread for `newTopic` (the open one with its slug, else a closed one opened again, else a new
 * one). `addThread(init)` makes and stores a thread (the store's `newThread`)
 */
export function threadForTopic(doc, newTopic, addThread, now) {
  const slug = slugify(newTopic.slug || newTopic.name) || 'thema';
  const same = doc.threads.filter((t) => t.slug && sameTopic(t.slug, slug));
  const open = same.find((t) => !t.closed) ?? same[0];
  if (open) {
    if (open.closed) {
      open.closed = false;
      open.reopenedAt = now;
    }
    return open;
  }
  const name = String(newTopic.name || slug).trim() || slug;
  return addThread({
    name: { project: name, task: name },
    binding: null,
    parentKey: null,
    agents: [],
    now,
    readAt: now,
    autoName: false,
    origin: null,
    createdBy: 'topic',
    slug,
  });
}

const signature = (s) =>
  s.kind === 'merge'
    ? `merge:${s.thread}>${s.into}`
    : `split:${s.thread}>${s.to.thread ?? `new:${s.to.newTopic.slug}`}`;

/**
 * Suggestions from the judged messages inside threads: per thread C the messages that belong
 * elsewhere, grouped by where. Most of C's judged messages on one other thread X: merge C into X;
 * else split them off (to X or to a new topic). Dismissed ones stay away
 */
export function recomputeSuggestions(doc, now = Date.now()) {
  const topics = topicsOf(doc);
  doc.topics = topics;
  const merged = { ...doc.overrides?.merged, ...topics.merged };
  const live = new Set(
    doc.threads.filter((t) => !t.closed && finalOf(t.id, merged) === t.id).map((t) => t.id)
  );
  // a thread's messages: written in it (tag, CLI) and moved into it (model or user route); only
  // the ones written in it can belong elsewhere, the moved ones are on its topic by verdict or word
  const byThread = new Map();
  for (const [key, e] of Object.entries(topics.entries)) {
    if (e.by === 'turn') continue;
    const route = topics.routes[key];
    const own = !route && (e.by === 'tag' || e.by === 'user');
    const where = route ? finalOf(route.to, merged) : own ? finalOf(e.thread, merged) : null;
    if (!where || !live.has(where)) continue;
    const list = byThread.get(where) ?? [];
    list.push({ key, ...e, moved: !!route });
    byThread.set(where, list);
  }
  const next = [];
  for (const [thread, list] of byThread) {
    const judged = list.filter(
      (e) => e.moved || e.status === 'kept' || e.status === 'suggested' || e.status === 'fixed'
    );
    const away = judged.filter((e) => !e.moved && e.status === 'suggested' && e.suggest);
    const groups = new Map();
    for (const e of away) {
      const target = e.suggest.thread ? finalOf(e.suggest.thread, merged) : null;
      if (target === thread) continue;
      const id = target ?? `new:${e.suggest.newTopic.slug}`;
      const g = groups.get(id) ?? { target, newTopic: e.suggest.newTopic, keys: [], confidence: 0 };
      g.keys.push(e.key);
      g.confidence = Math.max(g.confidence, e.confidence ?? 0);
      groups.set(id, g);
    }
    for (const g of groups.values()) {
      const mergeIt = g.target && live.has(g.target) && g.keys.length * 2 > judged.length;
      const s = mergeIt
        ? { kind: 'merge', thread, into: g.target, confidence: g.confidence }
        : {
            kind: 'split',
            thread,
            keys: g.keys,
            to: g.target ? { thread: g.target } : { newTopic: g.newTopic },
            confidence: g.confidence,
          };
      if (s.kind === 'split' && s.to.thread && !live.has(s.to.thread)) continue;
      const sig = signature(s);
      if (topics.dismissed.includes(sig)) continue;
      const was = topics.suggestions.find((x) => signature(x) === sig);
      next.push({ ...s, id: was?.id ?? crypto.randomUUID().slice(0, 8), at: was?.at ?? now });
    }
  }
  topics.suggestions = next;
  return next;
}

/**
 * The model's verdict on one message. In the main chat: at or above the auto threshold it moves
 * (existing thread or a new one), at or above the suggest threshold it is a suggestion, else it
 * stays. Inside a thread it never moves by itself: another topic is a split / merge suggestion.
 * `verdict` null: the model failed, the message stays and shows as not assigned
 */
export function applyVerdict(doc, job, verdict, addThread, now = Date.now()) {
  const topics = topicsOf(doc);
  doc.topics = topics;
  const entry = topics.entries[job.key];
  // corrected meanwhile (or gone): the user's word stands
  if (!entry || entry.status !== 'pending') return entry ?? null;
  if (!verdict) {
    entry.status = 'unassigned';
    entry.at = now;
    return entry;
  }
  const confidence = verdict.confidence ?? 0;
  entry.confidence = confidence;
  if (Number.isFinite(verdict.ms)) entry.ms = verdict.ms;
  entry.at = now;
  const merged = { ...doc.overrides?.merged, ...topics.merged };
  const existing =
    verdict.thread && doc.threads.find((t) => t.id === verdict.thread)
      ? finalOf(verdict.thread, merged)
      : null;
  // a "new" topic whose slug a thread carries already is that thread
  const bySlug =
    !existing && verdict.newTopic
      ? doc.threads.find((t) => !t.closed && t.slug && sameTopic(t.slug, verdict.newTopic.slug))
      : null;
  const target = existing ?? (bySlug ? finalOf(bySlug.id, merged) : null);
  const suggest = target
    ? { thread: target }
    : verdict.newTopic
      ? { newTopic: verdict.newTopic }
      : null;
  const here = job.thread;
  if (!suggest || (target && target === here) || confidence < SUGGEST_CONFIDENCE) {
    entry.status = 'kept';
    if (here) recomputeSuggestions(doc, now);
    return entry;
  }
  if (here) {
    entry.status = 'suggested';
    entry.suggest = suggest;
    recomputeSuggestions(doc, now);
    return entry;
  }
  if (confidence >= AUTO_ASSIGN_CONFIDENCE) {
    const thread = target
      ? doc.threads.find((t) => t.id === target)
      : threadForTopic(doc, verdict.newTopic, addThread, now);
    topics.routes[job.key] = { to: thread.id, by: 'auto' };
    entry.status = 'auto';
    entry.thread = thread.id;
    return entry;
  }
  entry.status = 'suggested';
  entry.suggest = suggest;
  return entry;
}

const pushOp = (topics, op) => {
  topics.ops = [...topics.ops, op].slice(-OPS_MAX);
  return op;
};

/** Routes `keys` (and the answers of their turns) to `to` as the user's word; the step to undo */
function routeKeys(doc, entries, keys, to, now) {
  const topics = doc.topics;
  const before = { routes: {}, entries: {} };
  const all = [...new Set(keys.flatMap((k) => [k, ...turnAnswers(entries, k)]))];
  for (const key of all) {
    before.routes[key] = topics.routes[key] ?? null;
    const e = topics.entries[key];
    before.entries[key] = e ? { ...e } : null;
    // an answer follows its prompt and stays an answer (never a message of its own)
    const turn = e?.by === 'turn';
    topics.routes[key] = turn ? { to, by: 'turn', turn: true } : { to, by: 'user' };
    if (!e) continue;
    e.thread = to;
    e.at = now;
    if (turn) continue;
    e.status = 'fixed';
    e.by = 'user';
    delete e.suggest;
  }
  return before;
}

/**
 * The user's correction of one message: to a thread, to the main chat or to a new topic
 * (`{ name }`). Its answers go along. Returns the step (undo with `undoOp`)
 * @param {string | { name: string }} to
 */
export function assignEntry(doc, entries, key, to, addThread, now = Date.now()) {
  const topics = topicsOf(doc);
  doc.topics = topics;
  if (!entries.some((e) => e.key === key))
    throw Object.assign(new Error('No such message'), { status: 404 });
  let created = null;
  let target;
  if (typeof to === 'object') {
    const slug = slugify(to.name);
    if (!slug) throw Object.assign(new Error('A topic needs a name'), { status: 400 });
    const had = new Set(doc.threads.map((t) => t.id));
    const thread = threadForTopic(doc, { slug, name: to.name.trim() }, addThread, now);
    if (!had.has(thread.id)) created = thread.id;
    target = thread.id;
  } else if (to === 'main') target = 'main';
  else {
    const thread = doc.threads.find((t) => t.id === to);
    if (!thread) throw Object.assign(new Error('No thread with this id'), { status: 404 });
    target = finalOf(thread.id, { ...doc.overrides?.merged, ...topics.merged });
  }
  const before = routeKeys(doc, entries, [key], target, now);
  recomputeSuggestions(doc, now);
  return pushOp(topics, {
    id: crypto.randomUUID().slice(0, 8),
    kind: 'assign',
    to: target,
    created,
    at: now,
    before: { ...before, merged: {} },
  });
}

/** Applies a suggestion (one click): split moves its messages, merge joins two threads */
export function applySuggestion(doc, entries, id, addThread, now = Date.now()) {
  const topics = topicsOf(doc);
  doc.topics = topics;
  const s = topics.suggestions.find((x) => x.id === id);
  if (!s) throw Object.assign(new Error('No such suggestion'), { status: 404 });
  topics.suggestions = topics.suggestions.filter((x) => x.id !== id);
  topics.dismissed = [...topics.dismissed, signature(s)];
  if (s.kind === 'merge') {
    const before = { [s.thread]: topics.merged[s.thread] ?? null };
    topics.merged[s.thread] = s.into;
    // the messages that pointed at the target are on their topic now
    const merged = { ...doc.overrides?.merged, ...topics.merged };
    const entriesBefore = {};
    for (const [key, e] of Object.entries(topics.entries)) {
      if (e.status !== 'suggested' || !e.suggest?.thread) continue;
      if (finalOf(e.suggest.thread, merged) !== finalOf(s.into, merged)) continue;
      entriesBefore[key] = { ...e };
      e.status = 'kept';
      e.at = now;
      delete e.suggest;
    }
    recomputeSuggestions(doc, now);
    return pushOp(topics, {
      id: crypto.randomUUID().slice(0, 8),
      kind: 'merge',
      signature: signature(s),
      thread: s.thread,
      to: s.into,
      created: null,
      at: now,
      before: { routes: {}, entries: entriesBefore, merged: before },
    });
  }
  let created = null;
  let target = s.to.thread;
  if (!target) {
    const had = new Set(doc.threads.map((t) => t.id));
    const thread = threadForTopic(doc, s.to.newTopic, addThread, now);
    if (!had.has(thread.id)) created = thread.id;
    target = thread.id;
  }
  const before = routeKeys(doc, entries, s.keys, target, now);
  recomputeSuggestions(doc, now);
  return pushOp(topics, {
    id: crypto.randomUUID().slice(0, 8),
    kind: 'split',
    signature: signature(s),
    thread: s.thread,
    to: target,
    created,
    at: now,
    before: { ...before, merged: {} },
  });
}

export function dismissSuggestion(doc, id) {
  const topics = topicsOf(doc);
  doc.topics = topics;
  const s = topics.suggestions.find((x) => x.id === id);
  if (!s) throw Object.assign(new Error('No such suggestion'), { status: 404 });
  topics.suggestions = topics.suggestions.filter((x) => x.id !== id);
  topics.dismissed = [...topics.dismissed, signature(s)];
}

/**
 * Takes the last step back exactly (a stack: the step before is next): the routes, entries and
 * merges it changed get their earlier values, answers follow their prompts again; a thread it
 * made is closed (never deleted). Nothing else changes
 */
export function undoOp(doc, id, now = Date.now()) {
  const topics = topicsOf(doc);
  doc.topics = topics;
  const op = topics.ops.find((o) => o.id === id);
  if (!op) throw Object.assign(new Error('Nothing to undo'), { status: 409 });
  // an older step undone over a later one would bring back values the later one replaced
  if (topics.ops.at(-1) !== op)
    throw Object.assign(new Error('Undo the later step first'), { status: 409 });
  for (const [key, was] of Object.entries(op.before.routes)) {
    if (was) topics.routes[key] = was;
    else delete topics.routes[key];
  }
  for (const [key, entry] of Object.entries(op.before.entries ?? {}))
    if (entry) topics.entries[key] = { ...entry, at: now };
  // answers that came after the step follow their prompt again on the next pass
  if (op.kind !== 'merge')
    for (const [key, r] of Object.entries(topics.routes))
      if (r.turn && r.to === op.to && !(key in op.before.routes)) delete topics.routes[key];
  for (const [thread, was] of Object.entries(op.before.merged)) {
    if (was) topics.merged[thread] = was;
    else delete topics.merged[thread];
  }
  if (op.created) {
    const thread = doc.threads.find((t) => t.id === op.created);
    const used = Object.values(topics.routes).some((r) => r.to === op.created && !r.turn);
    if (thread && !used) thread.closed = true;
  }
  topics.ops = topics.ops.filter((o) => o.id !== id);
  // the suggestion this step applied is offered again (an explicit dismiss stays dismissed)
  if (op.signature) topics.dismissed = topics.dismissed.filter((sig) => sig !== op.signature);
  recomputeSuggestions(doc, now);
  return op;
}

/**
 * Postfach rows to this orchestrator with a `thema` (since topics began): each topic is a thread
 * with that exact slug (an existing Postfach topic is never renamed), opened on its first row
 */
export function syncPostfachTopics(doc, rows, addThread) {
  const topics = topicsOf(doc);
  doc.topics = topics;
  if (topics.since === null) return [];
  const made = [];
  for (const row of rows) {
    const thema = String(row.thema ?? '').trim();
    if (!thema || Date.parse(row.ts) < topics.since) continue;
    if (doc.threads.some((t) => t.slug && sameTopic(t.slug, thema))) continue;
    const at = Date.parse(row.ts);
    made.push(
      addThread({
        name: { project: thema, task: thema },
        binding: null,
        parentKey: null,
        agents: [],
        now: at,
        readAt: at,
        autoName: false,
        origin: {
          text: String(row.text ?? '').slice(0, 4000),
          at,
          agentId: row.von,
          from: 'agent',
        },
        createdBy: 'topic',
        slug: thema,
      })
    );
  }
  return made;
}

/**
 * What the UI needs of the topic layer: status per message, open suggestions, the last step. A
 * message's thread is where it shows now: through the merges of both layers (`overrides`: the
 * tidy-up layer), so its chip names the thread it was merged into
 */
export function topicsView(topics, overrides) {
  const t = { ...emptyTopics(), ...topics };
  const merged = { ...overrides?.merged, ...t.merged };
  const entries = {};
  for (const [key, e] of Object.entries(t.entries)) {
    if (e.by === 'turn') continue;
    entries[key] = {
      status: e.status,
      thread: finalOf(e.thread, merged),
      ...(e.confidence !== undefined ? { confidence: e.confidence } : {}),
      ...(e.suggest ? { suggest: e.suggest } : {}),
    };
  }
  const last = t.ops.at(-1);
  return {
    entries,
    suggestions: t.suggestions,
    lastOp: last
      ? { id: last.id, kind: last.kind, to: last.to, thread: last.thread ?? null, at: last.at }
      : null,
  };
}

/**
 * The server's side of the topic layer: one pass per thread-list read marks new messages, the
 * model judges them in the background (at most `concurrency` calls at once, each message once;
 * a pass after a restart picks up what was still pending), the verdict lands in the thread file.
 * The UI never waits for the model: the next poll shows the verdict
 * @param {{ store: ReturnType<import('./orchestratorThreads.js').createThreadStore>, classify: (input: { message: string, candidates: object[] }) => Promise<object> }} deps
 */
export function createTopicAssigner({ store, classify, concurrency = 2, log = console }) {
  const inflight = new Set();
  // a verdict that could not be stored is not asked again in this process (no endless model calls)
  const failed = new Set();
  const queue = [];
  let running = 0;
  const pump = () => {
    while (running < concurrency && queue.length) {
      const { owner, job } = queue.shift();
      running++;
      const candidates = topicCandidates(store.state(owner));
      Promise.resolve()
        .then(() => classify({ message: job.text, candidates }))
        .catch((error) => {
          log.warn?.('[topics] classifier:', error.message);
          return null;
        })
        .then((verdict) => store.topics(owner, (doc, add) => applyVerdict(doc, job, verdict, add)))
        .catch((error) => {
          failed.add(`${owner}\n${job.key}`);
          log.warn?.('[topics] verdict:', error.message);
        })
        .finally(() => {
          running--;
          inflight.delete(`${owner}\n${job.key}`);
          pump();
        });
    }
  };
  return {
    /**
     * @param {string} owner thread file key
     * @param {{ key: string, kind: string, text: string, ts: number|null, thread: string|null }[]} entries routed, tags stripped
     * @param {Record<string, string>} cliEntries the orchestrator's own moves
     */
    sync(owner, entries, cliEntries = {}) {
      store.topics(owner, (doc) => syncTopics(doc, entries, { cliEntries }));
      const pending = store.state(owner).topics?.entries ?? {};
      for (const e of entries) {
        const id = `${owner}\n${e.key}`;
        if (pending[e.key]?.status !== 'pending' || inflight.has(id) || failed.has(id)) continue;
        inflight.add(id);
        queue.push({ owner, job: { key: e.key, text: e.text, thread: e.thread ?? null } });
      }
      pump();
    },
    /** Messages waiting for or in a model call */
    busy: () => inflight.size,
  };
}

/** Open threads the model may pick (merged sources are no choice), with a hint of their content */
export function topicCandidates({ threads, overrides }) {
  const merged = overrides?.merged ?? {};
  return threads
    .filter((t) => !t.closed && finalOf(t.id, merged) === t.id)
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
    .map((t) => ({
      id: t.id,
      slug: t.slug ?? null,
      name: [...new Set([t.name.project, t.name.task])].join(' · '),
      hint: t.origin?.text ?? '',
    }));
}

/**
 * What a thread shows of its topic: the id, its Postfach rows (any spelling of the topic) and its
 * handoff file (the exact name first, else one spelled otherwise). Only files listed in
 * `handoffDir` count: a topic is a name, never a path
 */
export function topicFields(thread, rows, handoffDir) {
  if (!thread.slug) return {};
  let handoff = null;
  if (handoffDir) {
    let names = [];
    try {
      names = fs.readdirSync(handoffDir).filter((n) => n.endsWith('.md'));
    } catch {
      // no handoff dir: no file
    }
    const name =
      names.find((n) => n === `${thread.slug}.md`) ??
      names.find((n) => sameTopic(n.slice(0, -3), thread.slug));
    if (name) handoff = path.join(handoffDir, name);
  }
  return {
    slug: thread.slug,
    mail: rows
      .filter((r) => sameTopic(r.thema, thread.slug))
      .map(({ id, ts, von, typ, text }) => ({ id, ts, from: von, type: typ, text })),
    handoff,
  };
}
