/**
 * Per-session context for the Agents View: git repo/branch, open issues/PRs (gh) and sub-agents.
 */
import { execFile } from 'child_process';
import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import { setImmediate as nextTurn } from 'timers/promises';
import * as agentService from './agentService.js';
import { listChats } from './chatService.js';
import { piSessionsDir } from './chatTranscripts.js';
import { NL, scanJsonLines } from './jsonLines.js';
import { findOmpSessionFile, ompSessionsDir, readContextTokens } from './ompSessions.js';
import {
  mainCheckoutOf,
  projectCatalog,
  projectIdFor,
  scanAllDirectories,
} from './scannerService.js';
import { settingsService } from './settingsService.js';
import { githubPolling, restGet } from './githubApi.js';

// Repos whose sessions just changed: short, so a pull request an agent opened shows at the end of its
// turn (unchanged lists answer 304 and cost no rate limit)
const GH_TTL_MS = 10_000;
const CONCURRENCY = 4;
// Repos of sessions without a change since the last compute: git and gh are re-read this rarely
// (PR merges, CI and edits outside an agent leave no session event)
const QUIET_MAX_AGE_MS = 5 * 60_000;
// A PR's mergeability and CI change without changing the PR list (base moved, check re-run)
const PR_DETAIL_MAX_AGE_MS = QUIET_MAX_AGE_MS;
// Checks start a little after a push: a PR without any is re-read this long after it changed
const CI_START_WINDOW_MS = 10 * 60_000;
const ghCache = new Map(); // slug -> { at, value, promise }; value: last successful read
const prCache = new Map(); // `${slug}#${number}` -> what pullState read for that PR
const gitCache = new Map(); // dir -> { key, at, promise }
const LSOF_TTL_MS = 5_000;
let serverScan = null; // { at, promise }
let parentScan = null; // { at, promise }
// A hostile repo config must not execute code (fsmonitor, hooks) when we only read status.
const GIT_SAFE = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null'];

// lenient: keep stdout on a non-zero exit (lsof exits 1 when any listed pid vanished).
function run(cmd, args, cwd, timeout = 5000, { lenient = false, maxBuffer = 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, maxBuffer }, (error, stdout) =>
      resolve(error && !(lenient && error.code === 1 && stdout) ? null : String(stdout))
    );
  });
}

/**
 * "owner/repo" from a github remote URL (https, ssh, ssh://), else null.
 */
export function parseGithubSlug(remote) {
  const match = String(remote || '')
    .trim()
    .match(/github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  return match ? `${match[1]}/${match[2]}` : null;
}

/**
 * Parse `git rev-list --left-right --count @{u}...HEAD` ("behind\tahead").
 */
export function parseAheadBehind(output) {
  const [behind, ahead] = String(output || '')
    .trim()
    .split(/\s+/)
    .map(Number);
  return Number.isFinite(behind) && Number.isFinite(ahead)
    ? { ahead, behind }
    : { ahead: 0, behind: 0 };
}

/**
 * Sub-agents from state.json `fan` entries (agent-like kind, no doneAt = running).
 * shortcut: `fan` is undocumented; without it only inFlight.kinds is known (running = 1 if a
 * local_agent is in flight). Revisit if Claude Code exposes real sub-agent state.
 */
export function deriveSubagents(state) {
  const fan = Array.isArray(state?.fan)
    ? state.fan.filter((f) => /agent/i.test(f?.kind || ''))
    : [];
  if (fan.length) {
    const running = fan.filter((f) => !f.doneAt);
    return {
      running: running.length,
      total: fan.length,
      names: running.map((f) => String(f.label || f.id)).slice(0, 10),
    };
  }
  const live =
    Array.isArray(state?.inFlight?.kinds) && state.inFlight.kinds.includes('local_agent');
  return { running: live ? 1 : 0, total: live ? 1 : 0, names: [] };
}

/**
 * Repo identity from `git rev-parse --path-format=absolute --git-common-dir --git-dir --show-toplevel`.
 * A linked worktree has a git-dir below the common dir; its repo name is the MAIN checkout's
 * (dirname of the common dir, or the bare repo folder without ".git"). `root` is that main
 * checkout's path, shared by every subfolder and worktree of the repo.
 */
export function resolveRepoIdentity({ top, gitDir, commonDir }) {
  const isWorktree =
    Boolean(commonDir && gitDir) && path.resolve(commonDir) !== path.resolve(gitDir);
  if (!isWorktree) {
    return {
      name: path.basename(top),
      root: top,
      isWorktree: false,
      worktreeName: null,
      worktreePath: null,
    };
  }
  const root = mainCheckoutOf(commonDir);
  const name = path.basename(root).replace(/\.git$/, '');
  return { name, root, isWorktree: true, worktreeName: path.basename(top), worktreePath: top };
}

/** `git status --porcelain` → untracked (`??`) and other changed paths */
export function statusCounts(porcelain) {
  const lines = String(porcelain || '')
    .split('\n')
    .filter((l) => l.trim());
  const untracked = lines.filter((l) => l.startsWith('??')).length;
  return { untracked, changed: lines.length - untracked };
}

export async function gitInfo(dir) {
  const ids = await run(
    'git',
    [
      ...GIT_SAFE,
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
      '--git-dir',
      '--show-toplevel',
    ],
    dir
  );
  const [commonDir, gitDir, top] = String(ids || '')
    .split('\n')
    .map((l) => l.trim());
  if (!top) return null;
  const [branch, status, counts, remote] = await Promise.all([
    run('git', [...GIT_SAFE, 'rev-parse', '--abbrev-ref', 'HEAD'], dir),
    run('git', [...GIT_SAFE, 'status', '--porcelain'], dir),
    run('git', [...GIT_SAFE, 'rev-list', '--left-right', '--count', '@{u}...HEAD'], dir),
    run('git', [...GIT_SAFE, 'remote', 'get-url', 'origin'], dir),
  ]);
  const name = branch?.trim();
  return {
    ...resolveRepoIdentity({ top, gitDir, commonDir }),
    slug: parseGithubSlug(remote),
    branch: name && name !== 'HEAD' ? name : null,
    dirty: Boolean(status?.trim()),
    ...statusCounts(status),
    ...parseAheadBehind(counts),
  };
}

const MODEL_TAIL_BYTES = 64 * 1024;
// A single assistant line (large Write/tool_use input) can exceed the tail: widen up to this cap
const MODEL_MAX_BYTES = 1024 * 1024;
const modelCache = new Map(); // transcript file -> { mtimeMs, model }

/**
 * Model of the latest main-thread assistant entry in a transcript tail, else null.
 * Sub-agent (sidechain) turns and "<synthetic>" placeholders are not the session's model.
 */
export function parseModelFromTranscript(text) {
  const lines = String(text || '').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    let entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch {
      continue; // blank line or the partial first line of the tail
    }
    const model = entry?.message?.model;
    if (entry?.type === 'assistant' && !entry.isSidechain && model && model !== '<synthetic>') {
      return String(model);
    }
  }
  return null;
}

/**
 * Transcript files to try for a session, best first. The job state's scan path wins: a session that
 * entered a worktree (EnterWorktree) writes under the worktree's project slug, not under its cwd.
 */
export function transcriptCandidates(session) {
  const files = session.transcriptPath ? [session.transcriptPath] : [];
  if (session.sessionId) {
    for (const dir of [session.cwd, session.worktree]) {
      if (!dir) continue;
      files.push(
        path.join(
          agentService.paths.PROJECTS_DIR,
          agentService.projectSlug(dir),
          `${session.sessionId}.jsonl`
        )
      );
    }
  }
  return [...new Set(files)];
}

/** `--model` from a background job's start flags; stands in until the transcript names a model */
export function modelFromFlags(flags) {
  if (!Array.isArray(flags)) return null;
  const i = flags.lastIndexOf('--model');
  return i >= 0 && flags[i + 1] ? String(flags[i + 1]) : null;
}

export async function sessionModel(session) {
  for (const file of transcriptCandidates(session)) {
    try {
      const { mtimeMs, size } = await fsp.stat(file);
      const hit = modelCache.get(file);
      if (hit?.mtimeMs === mtimeMs) return hit.model;
      let model = null;
      const handle = await fsp.open(file, 'r');
      try {
        for (let window = MODEL_TAIL_BYTES; ; window *= 4) {
          const length = Math.min(size, window);
          const buffer = Buffer.alloc(length);
          await handle.read(buffer, 0, length, size - length);
          model = parseModelFromTranscript(buffer.toString('utf-8'));
          if (model || length >= size || window >= MODEL_MAX_BYTES) break;
        }
      } finally {
        await handle.close();
      }
      modelCache.set(file, { mtimeMs, model });
      return model;
    } catch {
      // no transcript under this path, try the next
    }
  }
  return null;
}

const CACHE_TTL_5M = 5 * 60_000;
const CACHE_TTL_1H = 60 * 60_000;
const CACHE_CHUNK_BYTES = 1024 * 1024;
const USAGE_NEEDLES = [Buffer.from('"usage"')];
const cacheUsageCache = new Map(); // transcript file -> { offset, usage }

/**
 * Folds the main-thread assistant turns of a transcript chunk (Buffer) into the running prompt-cache
 * stats. A turn is split into one line per content block sharing message.id: counted once.
 */
export function accumulateCacheUsage(prev, chunk) {
  const usage = prev
    ? { ...prev }
    : {
        turns: 0,
        hits: 0,
        readTokens: 0,
        inputTokens: 0,
        lastAt: null,
        ttlMs: null,
        cachedTokens: 0,
        lastMessageId: null,
      };
  scanJsonLines(chunk, USAGE_NEEDLES, (entry) => {
    const u = entry?.message?.usage;
    if (entry?.type !== 'assistant' || entry.isSidechain || !u) return;
    if (entry.message.model === '<synthetic>') return;
    const at = Date.parse(entry.timestamp);
    const read = u.cache_read_input_tokens || 0;
    const written = u.cache_creation_input_tokens || 0;
    if (entry.message.id && entry.message.id === usage.lastMessageId) {
      if (Number.isFinite(at)) usage.lastAt = Math.max(usage.lastAt || 0, at);
      return;
    }
    usage.lastMessageId = entry.message.id || null;
    usage.turns += 1;
    if (read > 0) usage.hits += 1;
    usage.readTokens += read;
    usage.inputTokens += read + written + (u.input_tokens || 0);
    usage.cachedTokens = read + written + (u.input_tokens || 0);
    if (u.cache_creation?.ephemeral_1h_input_tokens > 0) usage.ttlMs = CACHE_TTL_1H;
    else if (u.cache_creation?.ephemeral_5m_input_tokens > 0) usage.ttlMs = CACHE_TTL_5M;
    // A read-only turn refreshes the cache with the TTL it was written with
    else if (usage.ttlMs === null) usage.ttlMs = CACHE_TTL_5M;
    if (Number.isFinite(at)) usage.lastAt = at;
  });
  return usage;
}

// Native 1M-window models, as in Claude Code's own model table (opus 4.7+, every 5.x family)
const NATIVE_1M_MODEL = /claude-(opus-4-[78]|(opus|sonnet|haiku|fable)-5)/;

/** Context window of a model; ids never carry it, so `[1m]` or >200k usage also implies 1M */
export function contextWindowFor(model, cachedTokens) {
  const id = String(model || '');
  return NATIVE_1M_MODEL.test(id) || id.includes('[1m]') || cachedTokens > 200_000
    ? 1_000_000
    : 200_000;
}

/** Prompt-cache usage of one transcript; reads only the bytes appended since the last call */
async function readCacheUsage(file) {
  const { size } = await fsp.stat(file);
  let hit = cacheUsageCache.get(file);
  if (!hit || size < hit.offset) hit = { offset: 0, usage: null };
  if (size === hit.offset) return hit.usage;
  const handle = await fsp.open(file, 'r');
  try {
    for (let chunk = CACHE_CHUNK_BYTES; hit.offset < size; ) {
      const buffer = Buffer.alloc(Math.min(chunk, size - hit.offset));
      await handle.read(buffer, 0, buffer.length, hit.offset);
      // Only complete lines: a partially written last line is read again next time
      const end = buffer.lastIndexOf(NL) + 1;
      if (end === 0) {
        if (buffer.length < chunk) break; // the rest is an unfinished line
        chunk *= 2; // one line longer than the chunk
        continue;
      }
      chunk = CACHE_CHUNK_BYTES;
      hit = {
        offset: hit.offset + end,
        usage: accumulateCacheUsage(hit.usage, buffer.subarray(0, end)),
      };
      await nextTurn(); // first reads are hundreds of MB: let the server answer in between
    }
  } finally {
    await handle.close();
  }
  cacheUsageCache.set(file, hit);
  return hit.usage;
}

// One transcript at a time: reads finishing together are all parsed in the same loop turn, which
// blocked the server for seconds after a start with many sessions. A second caller of the same
// file waits for the first and finds its result.
let cacheReads = Promise.resolve();
function queueCacheRead(file) {
  const read = cacheReads.then(() => readCacheUsage(file));
  cacheReads = read.catch(() => {});
  return read;
}

/** Prompt-cache stats of a session */
export async function sessionCache(session, model) {
  for (const file of transcriptCandidates(session)) {
    let u;
    try {
      u = await queueCacheRead(file);
    } catch (err) {
      if (err.code === 'ENOENT') continue; // no transcript under this path, try the next
      throw err;
    }
    if (!u?.turns || !u.lastAt) return null;
    return {
      lastActivityAt: u.lastAt,
      ttlMs: u.ttlMs,
      cachedTokens: u.cachedTokens,
      contextWindow: contextWindowFor(model, u.cachedTokens),
      hits: u.hits,
      turns: u.turns,
      hitRatio: u.inputTokens ? u.readTokens / u.inputTokens : 0,
    };
  }
  return null;
}

/**
 * Tokens in the model context of a session's latest turn, null when unknown. Claude: the last
 * turn of the prompt-cache stats; omp and pi: the newest assistant usage of the session file.
 * `harness` is set on chat panes; a listed omp row says `ptyCommand: 'omp'`.
 */
export async function sessionContextTokens(
  session,
  cache,
  { ompDir = ompSessionsDir(), piDir = piSessionsDir() } = {}
) {
  if (typeof cache?.cachedTokens === 'number') return cache.cachedTokens;
  const harness = session.harness ?? (session.ptyCommand === 'omp' ? 'omp' : null);
  if (harness !== 'omp' && harness !== 'pi') return null;
  const file = await findOmpSessionFile(session.sessionId, harness === 'pi' ? piDir : ompDir);
  return file ? readContextTokens(file).catch(() => null) : null;
}

const CI_FAIL = new Set([
  'FAILURE',
  'TIMED_OUT',
  'CANCELLED',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
  'ERROR',
]);
const CI_PASS = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);

/**
 * Aggregate gh `statusCheckRollup` (CheckRun: status/conclusion, StatusContext: state).
 */
export function summarizeChecks(rollup) {
  let ciPassed = 0;
  let ciFailed = 0;
  let ciPending = 0;
  for (const c of Array.isArray(rollup) ? rollup : []) {
    const result = String(c?.conclusion || c?.state || '').toUpperCase();
    const done = c?.status ? String(c.status).toUpperCase() === 'COMPLETED' : Boolean(result);
    if (!done || !result || result === 'PENDING' || result === 'EXPECTED') ciPending++;
    else if (CI_FAIL.has(result)) ciFailed++;
    else if (CI_PASS.has(result)) ciPassed++;
    else ciPending++;
  }
  const ci = ciFailed ? 'failure' : ciPending ? 'pending' : ciPassed ? 'success' : 'none';
  return { ci, ciPassed, ciFailed, ciPending };
}

/**
 * Map one `gh pr list --json ...` entry to AgentPullRequest.
 */
export function mapPullRequest(pr, slug) {
  const isDraft = Boolean(pr.isDraft);
  const mergeable = ['MERGEABLE', 'CONFLICTING'].includes(pr.mergeable) ? pr.mergeable : 'UNKNOWN';
  const reviewDecision = pr.reviewDecision || null;
  const checks = summarizeChecks(pr.statusCheckRollup);
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    author: pr.author?.login || null,
    isDraft,
    headRef: pr.headRefName,
    baseRef: pr.baseRefName,
    updatedAt: pr.updatedAt,
    reviewDecision,
    mergeable,
    ...checks,
    mergeReady:
      !isDraft &&
      mergeable === 'MERGEABLE' &&
      (checks.ci === 'success' || checks.ci === 'none') &&
      reviewDecision !== 'CHANGES_REQUESTED' &&
      reviewDecision !== 'REVIEW_REQUIRED' &&
      (!pr.mergeStateStatus || ['CLEAN', 'HAS_HOOKS'].includes(pr.mergeStateStatus)),
    repoSlug: slug,
  };
}

/** REST has no reviewDecision: the latest APPROVED / CHANGES_REQUESTED per reviewer decides */
export function reviewDecisionFrom(reviews) {
  const latest = new Map();
  for (const r of reviews || []) {
    if (['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r?.state)) {
      latest.set(r.user?.login ?? '', r.state);
    }
  }
  const states = [...latest.values()];
  if (states.includes('CHANGES_REQUESTED')) return 'CHANGES_REQUESTED';
  return states.includes('APPROVED') ? 'APPROVED' : null;
}

/**
 * REST pull (list entry) plus its mergeability, reviews and CI -> the `gh pr list --json` shape
 * mapPullRequest reads. Commit statuses (Woodpecker) and check runs (Actions) form the rollup.
 */
export function restPullFields(pull, { detail, reviews, statuses, checkRuns } = {}) {
  const upper = (v) => (v ? String(v).toUpperCase() : null);
  return {
    number: pull.number,
    title: pull.title,
    url: pull.html_url,
    // gh named bots `app/<name>` (the PR view's author filter shows that), REST `<name>[bot]`
    author: pull.user
      ? {
          login:
            pull.user.type === 'Bot'
              ? `app/${pull.user.login.replace(/\[bot\]$/, '')}`
              : pull.user.login,
        }
      : null,
    isDraft: Boolean(pull.draft),
    headRefName: pull.head?.ref,
    baseRefName: pull.base?.ref,
    updatedAt: pull.updated_at,
    reviewDecision: reviewDecisionFrom(reviews),
    mergeable:
      detail?.mergeable === true ? 'MERGEABLE' : detail?.mergeable === false ? 'CONFLICTING' : null,
    mergeStateStatus: upper(detail?.mergeable_state) ?? undefined,
    statusCheckRollup: [
      ...(statuses || []).map((s) => ({ state: upper(s.state) })),
      ...(checkRuns || []).map((c) => ({
        status: upper(c.status),
        conclusion: upper(c.conclusion),
      })),
      // CI never read (failed without an earlier answer): unknown is pending, never "no CI"
      ...(statuses && checkRuns ? [] : [{ state: 'PENDING' }]),
    ],
  };
}

const ISSUE_COUNT_CAP = 100; // as `gh issue list --limit 100` counted
const ISSUE_MAX_PAGES = 10;

/**
 * Open-issue count up to ISSUE_COUNT_CAP. GET /issues lists PRs too, so it pages on while PRs
 * fill the pages (every page conditional, unchanged = 304).
 */
async function ghIssues(slug) {
  let open = 0;
  for (let page = 1; page <= ISSUE_MAX_PAGES && open < ISSUE_COUNT_CAP; page++) {
    const { issues, full } = await restGet(
      `repos/${slug}/issues?state=open&per_page=100&page=${page}`,
      {
        map: (list) => ({
          issues: list.filter((i) => !i.pull_request).length,
          full: list.length === 100,
        }),
      }
    );
    open += issues;
    if (!full) break;
  }
  return { open: Math.min(open, ISSUE_COUNT_CAP), url: `https://github.com/${slug}/issues` };
}

const pickPull = (p) => ({
  number: p.number,
  title: p.title,
  html_url: p.html_url,
  user: p.user ? { login: p.user.login, type: p.user.type } : null,
  draft: p.draft,
  head: { ref: p.head?.ref, sha: p.head?.sha },
  base: { ref: p.base?.ref },
  updated_at: p.updated_at,
});

/** A failed read of one PR part keeps `fallback`; only a rate limit fails the whole repo read */
const orKeep = (promise, fallback) =>
  promise.catch((error) => {
    if (error?.rateLimited) throw error;
    return fallback;
  });

/**
 * One open PR as AgentPullRequest. Its mergeability and reviews are read when the list entry
 * changed (or the mergeability is still being computed / PR_DETAIL_MAX_AGE_MS old), its CI on a
 * new head, while pending, or after PR_DETAIL_MAX_AGE_MS. Every read is conditional (ETag).
 */
async function pullState(slug, pull, now) {
  const key = `${slug}#${pull.number}`;
  const sha = pull.head?.sha;
  const version = `${pull.updated_at}|${sha}`;
  const prev = prCache.get(key);
  const changed = prev?.version !== version;
  const state = changed
    ? { version, changedAt: now, detailAt: 0, reviews: prev?.reviews ?? [], ciAt: 0 }
    : { ...prev };
  const pr = `repos/${slug}/pulls/${pull.number}`;
  if (state.detail?.mergeable == null || now - state.detailAt >= PR_DETAIL_MAX_AGE_MS) {
    [state.detail, state.reviews] = await Promise.all([
      orKeep(
        restGet(pr, {
          map: (d) => ({ mergeable: d.mergeable, mergeable_state: d.mergeable_state }),
        }),
        state.detail
      ),
      orKeep(
        restGet(`${pr}/reviews?per_page=100`, {
          map: (list) => list.map((r) => ({ user: { login: r.user?.login }, state: r.state })),
        }),
        state.reviews
      ),
    ]);
    state.detailAt = now;
  }
  const ciOpen =
    state.ciState === 'pending' ||
    (state.ciState === 'none' && now - state.changedAt < CI_START_WINDOW_MS);
  if (!state.ciAt || ciOpen || now - state.ciAt >= PR_DETAIL_MAX_AGE_MS) {
    const commit = `repos/${slug}/commits/${sha}`;
    [state.statuses, state.checkRuns] = await Promise.all([
      orKeep(
        restGet(`${commit}/status?per_page=100`, {
          map: (s) => (s.statuses || []).map((x) => ({ state: x.state })),
        }),
        state.statuses
      ),
      orKeep(
        restGet(`${commit}/check-runs?per_page=100`, {
          map: (r) =>
            (r.check_runs || []).map((c) => ({ status: c.status, conclusion: c.conclusion })),
        }),
        state.checkRuns
      ),
    ]);
    state.ciAt = now;
  }
  const mapped = mapPullRequest(restPullFields(pull, state), slug);
  state.ciState = mapped.ci;
  prCache.set(key, state);
  return mapped;
}

async function ghPulls(slug) {
  const now = Date.now();
  const list = await restGet(`repos/${slug}/pulls?state=open&per_page=100`, {
    map: (pulls) => pulls.map(pickPull),
  });
  const pulls = list.filter((pr) => /^https:\/\/github\.com\//.test(pr.html_url));
  const open = new Set(pulls.map((pr) => `${slug}#${pr.number}`));
  for (const key of prCache.keys())
    if (key.startsWith(`${slug}#`) && !open.has(key)) prCache.delete(key);
  const items = new Array(pulls.length);
  await mapLimit(
    pulls.map((pr, i) => [pr, i]),
    2,
    async ([pr, i]) => (items[i] = await pullState(slug, pr, now))
  );
  return { open: items.length, url: `https://github.com/${slug}/pulls`, items };
}

/**
 * Open issues and PRs of `slug` over REST with ETags (unchanged = 304 = no rate limit).
 * `quiet`: no session of this repo changed since the last compute, so the data keeps longer.
 * A failed read keeps the last result until the next regular refresh; a rate limit pauses all
 * REST reads (githubApi). Off with the polling switch (dev/test instances).
 */
export function ghInfo(slug, quiet = false) {
  if (!githubPolling()) return Promise.resolve({ issues: null, pulls: null });
  const hit = ghCache.get(slug);
  const maxAge = quiet && !hit?.due ? QUIET_MAX_AGE_MS : GH_TTL_MS;
  if (hit && Date.now() - hit.at < maxAge) {
    // the change came too soon after the last read: the next call reads, even if all is quiet then
    if (!quiet) hit.due = true;
    return hit.promise;
  }
  // Cache the in-flight promise so concurrent polls share one read
  const entry = { at: Date.now(), value: hit?.value ?? null, promise: null };
  entry.promise = Promise.all([ghIssues(slug), ghPulls(slug)]).then(
    ([issues, pulls]) => (entry.value = { issues, pulls }),
    () => entry.value ?? { issues: null, pulls: null }
  );
  ghCache.set(slug, entry);
  return entry.promise;
}

/**
 * Parse `lsof -nP -iTCP -sTCP:LISTEN -FpcnL`: p<pid> c<cmd> then n<addr:port> per socket.
 * Only loopback / any-interface sockets count; duplicates (IPv4+IPv6) collapse to one port.
 */
export function parseListeningSockets(output) {
  const seen = new Set();
  const result = [];
  let pid = null;
  let command = '';
  for (const line of String(output || '').split('\n')) {
    const value = line.slice(1);
    if (line[0] === 'p') {
      pid = Number(value);
      command = '';
    } else if (line[0] === 'c') command = value;
    else if (line[0] === 'n' && pid) {
      const m = value.match(/^(?:\*|\[[^\]]*\]|[^:\s]+):(\d+)$/);
      if (!m || seen.has(`${pid}:${m[1]}`)) continue;
      seen.add(`${pid}:${m[1]}`);
      result.push({ pid, command, port: Number(m[1]) });
    }
  }
  return result;
}

/**
 * Parse `lsof -a -d cwd -p ... -Fpn` into pid -> cwd.
 */
export function parseCwds(output) {
  const map = new Map();
  let pid = null;
  for (const line of String(output || '').split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    else if (line[0] === 'n' && pid) map.set(pid, line.slice(1));
  }
  return map;
}

/**
 * True when dir is cwd or an ancestor of it. Home and root are too broad to own servers.
 */
export function dirOwnsCwd(dir, cwd) {
  if (!dir || !cwd || dir === '/' || dir === os.homedir()) return false;
  return cwd === dir || cwd.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
}

// Worktrees and job dirs nested in a session dir belong to other (maybe finished) sessions.
const FOREIGN_SUBDIR = /(^|\/)\.claude\/(worktrees|jobs)\/[^/]+(\/|$)/;

/** True when dir owns cwd: inside it, but not inside a nested foreign worktree or job dir. */
export function dirOwnsServerCwd(dir, cwd) {
  if (!dirOwnsCwd(dir, cwd)) return false;
  // dir's own name counts too: a session in ~/.claude must not own ~/.claude/jobs/<other>
  return !FOREIGN_SUBDIR.test(path.join(path.basename(dir), path.relative(dir, cwd)));
}

/** True when cwd lies in a .claude/worktrees/<x> or .claude/jobs/<x> dir. */
export function isOrphanCandidate(cwd) {
  return FOREIGN_SUBDIR.test(cwd || '');
}

/** Parse `ps -axo pid=,ppid=` into pid -> ppid. */
export function parseParents(output) {
  const map = new Map();
  for (const line of String(output || '').split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)$/);
    if (m) map.set(Number(m[1]), Number(m[2]));
  }
  return map;
}

/**
 * Which session owns each listening server. Only live sessions count (pid present in parents): a
 * finished session's worktree dir must not keep its leftover server. A session whose pid is an ancestor of the server
 * process wins; otherwise the most specific session dir containing its cwd (dirOwnsServerCwd).
 * Unowned servers in a worktree or job dir are orphans; other unowned ones (databases, apps) are ignored.
 * @param {{key: string, dir: string, pid?: number|null}[]} sessions dir already resolved (realpath)
 * @param {{pid: number, cwd: string}[]} servers cwd already resolved
 * @param {Map<number, number>} parents pid -> ppid
 * @returns {{owner: Map<object, string>, orphans: object[]}}
 */
export function assignServers(allSessions, servers, parents) {
  const sessions = allSessions.filter((s) => s.pid && parents.has(s.pid));
  const byPid = new Map(sessions.map((s) => [s.pid, s.key]));
  const owner = new Map();
  const orphans = [];
  for (const server of servers) {
    let key = null;
    const seen = new Set();
    for (let p = parents.get(server.pid); p && p > 1 && !seen.has(p); p = parents.get(p)) {
      seen.add(p);
      if (byPid.has(p)) {
        key = byPid.get(p);
        break;
      }
    }
    if (!key) {
      let best = null;
      for (const s of sessions) {
        if (dirOwnsServerCwd(s.dir, server.cwd) && (!best || s.dir.length > best.dir.length))
          best = s;
      }
      key = best?.key ?? null;
    }
    if (key) owner.set(server, key);
    else if (isOrphanCandidate(server.cwd)) orphans.push(server);
  }
  return { owner, orphans };
}

async function scanParents() {
  return parseParents(await run('ps', ['-axo', 'pid=,ppid='], undefined, 5000, { lenient: true }));
}

const sessionDir = (s) => (isDir(s.worktree) ? s.worktree : isDir(s.cwd) ? s.cwd : null);

/** Listening servers (cwd resolved) and which session owns each, from the current lsof/ps scans. */
async function scanOwnership(sessions) {
  const [listening, parents] = await Promise.all([listeningServers(), processParents()]);
  const resolved = listening.map((l) => ({ ...l, cwd: real(l.cwd) }));
  const owned = sessions.filter(sessionDir);
  return {
    resolved,
    ...assignServers(
      owned.map((s) => ({ key: s.id, dir: real(sessionDir(s)), pid: s.pid })),
      resolved,
      parents
    ),
  };
}

async function scanListeningServers() {
  const sockets = parseListeningSockets(
    await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-FpcnL'], undefined, 8000, {
      lenient: true,
    })
  ).filter((s) => s.pid !== process.pid && !/^(claude|\d+\.\d+\.\d+)$/i.test(s.command));
  if (!sockets.length) return [];
  const pids = [...new Set(sockets.map((s) => s.pid))];
  const cwds = parseCwds(
    await run('lsof', ['-a', '-d', 'cwd', '-p', pids.join(','), '-Fpn'], undefined, 8000, {
      lenient: true,
    })
  );
  return sockets
    .filter((s) => cwds.has(s.pid))
    .map((s) => ({
      port: s.port,
      pid: s.pid,
      command: s.command,
      url: `http://localhost:${s.port}`,
      cwd: cwds.get(s.pid),
    }))
    .sort((a, b) => a.port - b.port);
}

// One lsof scan shared by all sessions and polls within the TTL.
function listeningServers() {
  if (!serverScan || Date.now() - serverScan.at > LSOF_TTL_MS) {
    serverScan = { at: Date.now(), promise: scanListeningServers() };
  }
  return serverScan.promise;
}

function processParents() {
  if (!parentScan || Date.now() - parentScan.at > LSOF_TTL_MS) {
    parentScan = { at: Date.now(), promise: scanParents() };
  }
  return parentScan.promise;
}

async function readState(id) {
  try {
    const file = path.join(agentService.paths.JOBS_DIR, id, 'state.json');
    return JSON.parse(await fsp.readFile(file, 'utf-8'));
  } catch {
    return null;
  }
}

async function mapLimit(items, limit, fn) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]);
    })
  );
}

// lsof reports resolved paths, session dirs may be symlinked.
function real(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

function isDir(p) {
  try {
    return Boolean(p) && fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * What of a session can change its repo or PRs: its state and turn status (an agent edits,
 * commits and pushes during a turn) and its PR links. Not `detail` / `updatedAt`, which change
 * all through a turn.
 */
export function sessionSignature(s) {
  return `${s.id}:${s.state ?? ''}:${s.status ?? ''}:${s.displayState ?? ''}:${s.links?.length ?? 0}`;
}

/** A cached per-dir result is reused while its sessions are unchanged, up to `maxAgeMs` */
export function isCacheCurrent(entry, key, now, maxAgeMs = QUIET_MAX_AGE_MS) {
  return Boolean(entry) && entry.key === key && now - entry.at < maxAgeMs;
}

/** gitInfo of a dir, re-read only when one of its sessions changed (or after QUIET_MAX_AGE_MS) */
function cachedGitInfo(dir, key) {
  const hit = gitCache.get(dir);
  if (isCacheCurrent(hit, key, Date.now())) return { promise: hit.promise, changed: false };
  const entry = { key, at: Date.now(), promise: gitInfo(dir) };
  gitCache.set(dir, entry);
  return { promise: entry.promise, changed: true };
}

// The project scan takes ~0.3s warm: reused across context computes for this long
const PROJECTS_TTL_MS = 30_000;
let projectsCache = null; // { at, list }

/**
 * Every detected and custom project, disabled and merged ones included: a session's projectId is
 * the base project it runs in; the client maps merges and hides disabled ones (GET /api/apps),
 * so an override applies without waiting for the next compute.
 */
async function baseProjects() {
  if (!projectsCache || Date.now() - projectsCache.at > PROJECTS_TTL_MS) {
    let list = [];
    try {
      list = projectCatalog(await scanAllDirectories(), settingsService.getSettings());
    } catch (error) {
      console.warn('[Agents] Project scan for contexts failed:', error.message);
    }
    projectsCache = { at: Date.now(), list };
  }
  return projectsCache.list;
}

/** Sessions per base project id in the last computed contexts; null before the first compute */
export function cachedProjectSessionCounts() {
  const contexts = contextCache?.value?.contexts;
  if (!contexts) return null;
  const counts = {};
  for (const c of Object.values(contexts))
    if (c.projectId) counts[c.projectId] = (counts[c.projectId] || 0) + 1;
  return counts;
}

/**
 * @returns {Promise<{contexts: Record<string, import('../../types').AgentContext>, orphans: object[]}>}
 */
async function computeAgentContexts() {
  const listed = await agentService.currentSessions();
  // Chat panes (#189, every harness) are no list rows, but get repo, PRs and cache like one;
  // they own no servers (the ownership scan keeps to the listed sessions)
  const chats = listChats().map((c) => ({
    id: c.id,
    sessionId: c.sessionId,
    harness: c.harness,
    cwd: c.cwd,
    kind: 'interactive',
    chatModel: c.model,
  }));
  const sessions = [...listed, ...chats];
  const dirOf = sessionDir;
  const signatures = new Map(); // dir -> signatures of its sessions
  for (const s of sessions) {
    const dir = dirOf(s);
    if (dir) signatures.set(dir, [...(signatures.get(dir) ?? []), sessionSignature(s)]);
  }
  const keys = new Map([...signatures].map(([dir, list]) => [dir, list.sort().join('|')]));
  for (const dir of gitCache.keys()) if (!keys.has(dir)) gitCache.delete(dir);
  const repos = new Map();
  const changedDirs = new Set();
  await mapLimit([...keys.keys()], CONCURRENCY, async (dir) => {
    const { promise, changed } = cachedGitInfo(dir, keys.get(dir));
    if (changed) changedDirs.add(dir);
    repos.set(dir, await promise);
  });
  const slugs = [...new Set([...repos.values()].map((r) => r?.slug).filter(Boolean))];
  const activeSlugs = new Set([...changedDirs].map((dir) => repos.get(dir)?.slug));
  const remotes = new Map();
  await mapLimit(slugs, CONCURRENCY, async (slug) =>
    remotes.set(slug, await ghInfo(slug, !activeSlugs.has(slug)))
  );

  const { resolved, owner, orphans } = await scanOwnership(listed);
  const projects = sessions.length ? await baseProjects() : [];
  // eslint-disable-next-line no-unused-vars -- cwd is stripped from the response
  const publicServer = ({ cwd, ...server }) => server;
  const contexts = {};
  await Promise.all(
    sessions.map(async (s) => {
      const repo = repos.get(dirOf(s)) || null;
      const remote = repo?.slug ? remotes.get(repo.slug) : null;
      const model =
        (await sessionModel(s)) ?? modelFromFlags(s.respawnFlags) ?? s.chatModel ?? null;
      const cache = await sessionCache(s, model).catch(() => null);
      contexts[s.id] = {
        repo,
        projectId: projectIdFor(projects, { root: repo?.root, dirs: [s.worktree, s.cwd] }),
        model,
        cache,
        contextTokens: await sessionContextTokens(s, cache).catch(() => null),
        issues: remote?.issues || null,
        pulls: remote?.pulls || null,
        servers: resolved.filter((l) => owner.get(l) === s.id).map(publicServer),
        subagents:
          s.kind === 'background'
            ? deriveSubagents(await readState(s.id))
            : { running: 0, total: 0, names: [] },
      };
    })
  );
  // Orphans keep cwd: the panel shows which finished worktree or job they came from.
  return { contexts, orphans };
}

// Stale-while-revalidate: gh + lsof take 7-12s cold, so serve the last result and refresh behind it.
const CONTEXT_FRESH_MS = 10_000;
// `fresh` (asked after a session changed): a result at most this old, else wait for a recompute
const CONTEXT_FRESH_REQUEST_MS = 2_000;
let contextCache = null; // { at, value, promise }
let contextGeneration = 0;

/** Pids of the listening servers the dashboard shows: the only ones the stats route may report */
export async function getKnownServerPids() {
  const { contexts, orphans } = await agentSnapshot();
  return new Set([
    ...Object.values(contexts).flatMap((c) => c.servers.map((server) => server.pid)),
    ...orphans.map((server) => server.pid),
  ]);
}

/**
 * @param {{ fresh?: boolean }} [options] fresh: wait for a recompute instead of serving a stale one
 * @returns {Promise<Record<string, import('../../types').AgentContext>>}
 */
export async function getAgentContexts({ fresh = false } = {}) {
  return (await agentSnapshot({ fresh })).contexts;
}

/** Listening servers in a worktree or job dir that no running session owns. */
export async function getOrphanServers() {
  return (await agentSnapshot()).orphans;
}

/**
 * SIGTERM an orphan server. Only pids the panel lists as orphans, re-checked against a fresh session
 * list and fresh lsof/ps scans (same pid, port and cwd, still unowned), so a reused pid or a server a
 * resumed session meanwhile owns is not hit.
 * @returns {Promise<boolean>} false when pid is no (longer an) orphan
 */
export async function stopOrphanServer(pid) {
  const listed = (await getOrphanServers()).find((server) => server.pid === pid);
  if (!listed || pid === process.pid) return false;
  serverScan = null;
  parentScan = null;
  const { orphans } = await scanOwnership(await agentService.listSessions({ all: true }));
  if (!orphans.some((o) => o.pid === pid && o.port === listed.port && o.cwd === listed.cwd)) {
    return false;
  }
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return false;
  }
  // a compute still in flight holds the pre-kill scan: it must not repopulate the cache
  contextGeneration++;
  contextCache = null;
  serverScan = null;
  parentScan = null;
  return true;
}

function agentSnapshot({ fresh = false } = {}) {
  const maxAge = fresh ? CONTEXT_FRESH_REQUEST_MS : CONTEXT_FRESH_MS;
  if (contextCache?.value && Date.now() - contextCache.at < maxAge) {
    return Promise.resolve(contextCache.value);
  }
  if (!contextCache?.promise) {
    const generation = contextGeneration;
    const promise = computeAgentContexts().then(
      (value) => {
        if (generation === contextGeneration)
          contextCache = { at: Date.now(), value, promise: null };
        return value;
      },
      (error) => {
        if (contextCache && generation === contextGeneration) contextCache.promise = null;
        throw error;
      }
    );
    contextCache = { ...(contextCache || { at: 0, value: null }), promise };
  }
  return contextCache.value && !fresh ? Promise.resolve(contextCache.value) : contextCache.promise;
}
