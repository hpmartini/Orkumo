/**
 * Reboot resume: the harness session each agent pane runs, kept in `<data>/pane-sessions.json`.
 * A pane whose agent died with its holder (reboot, killed holder) comes back in the listing as a
 * row that names the pane and resumes the same session when the pane opens (agents-ui
 * `paneStandIns`). Written from the listing, which knows the current session id (also after
 * `/clear`); a pane leaves it when its agent exits on its own (exit code 0; a shutdown's SIGTERM
 * ends claude and omp with 143) or is stopped or removed.
 */
import fs from 'fs';
import path from 'path';
import { getDataPath } from './dataPath.js';
import { ptyEvents } from './ptyService.js';
import { paneIdOf } from '../../config/ptyEnv.js';

const file = () => path.join(getDataPath(), 'pane-sessions.json');

/** paneId → `{ id, harness, sessionId, cwd, name }` (`id`: the listing row's); read once */
let panes = null;

function load() {
  if (!panes) {
    try {
      panes = JSON.parse(fs.readFileSync(file(), 'utf8'));
    } catch {
      panes = {};
    }
  }
  return panes;
}

/** A crash mid-write must not lose every pane: write aside, then rename */
function write(target, data) {
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(tmp, target);
}

const save = () => write(file(), panes);

/**
 * Panes ended on purpose whose PTY may still run: a listing taken before it exited must not
 * record them again
 */
const ended = new Set();

/**
 * Panes ended on purpose until an agent starts in them again, also long after their PTY exited and
 * across a server restart: a window that was offline meanwhile reconnects after either
 */
let stopped = null;
const stoppedFile = () => path.join(getDataPath(), 'stopped-panes.json');
/** Far more than any window keeps open; the oldest go first */
const MAX_STOPPED = 500;

function stoppedPanes() {
  if (!stopped) {
    try {
      stopped = new Set(JSON.parse(fs.readFileSync(stoppedFile(), 'utf8')));
    } catch {
      stopped = new Set();
    }
  }
  return stopped;
}

function markStopped(paneId, isStopped) {
  const known = stoppedPanes();
  if (known.has(paneId) === isStopped) return;
  if (isStopped) known.add(paneId);
  else known.delete(paneId);
  while (known.size > MAX_STOPPED) known.delete(known.values().next().value);
  try {
    write(stoppedFile(), [...known]);
  } catch (error) {
    // a full disk must not turn a stop into an error; it still holds until the server restarts
    console.warn('[Panes] Stopped panes not saved:', error.message);
  }
}

/** The pane's agent ended for good: nothing to resume */
export function forgetPane(paneId) {
  ended.add(paneId);
  markStopped(paneId, true);
  panePids.delete(paneId);
  if (!load()[paneId]) return;
  delete panes[paneId];
  save();
}

/**
 * Session row `id` is being stopped or was removed: the pane that ran it has nothing to resume.
 * Returns an undo for a stop that failed: the next listing records the running pane again.
 */
export function forgetSession(id) {
  const gone = Object.entries(load())
    .filter(([, entry]) => entry.id === id)
    .map(([paneId]) => paneId);
  gone.forEach(forgetPane);
  return () =>
    gone.forEach((paneId) => {
      ended.delete(paneId);
      markStopped(paneId, false);
    });
}

/** The pane's agent ended on purpose (stop, its own exit): an open view must not start it again */
export const isPaneEnded = (paneId) => stoppedPanes().has(paneId);

// An agent that exits on its own ends its pane; a holder that died (reboot) reports no exit code
ptyEvents.on('exit', ({ sessionId, exitCode, signal, kind }) => {
  const paneId = paneIdOf(sessionId);
  // a `claude attach` view in the pane is no agent of it
  if (paneId && kind === 'agent' && exitCode === 0 && !signal) forgetPane(paneId);
});
// a pane's agent was ended on purpose (Stop, quick agent or orchestrator pane replaced)
ptyEvents.on('pane-ended', forgetPane);
ptyEvents.on('pane-started', (paneId) => markStopped(paneId, false));

/** The row a pane stands in with when its agent is gone: opening the pane resumes the session */
function resumeRow(paneId, { id, harness, sessionId, cwd, name }) {
  const omp = harness === 'omp';
  return {
    id,
    sessionId,
    kind: 'interactive',
    ...(omp && { ptyCommand: 'omp' }),
    ptyArgs: omp ? ['-r', sessionId] : ['--resume', sessionId],
    paneId,
    cwd,
    name,
    pid: null,
    status: null,
    state: 'done',
    detail: 'ended with its process, resumes when opened',
    pinned: false,
    order: null,
    links: [],
    displayState: 'completed',
  };
}

/** paneId → pid of its agent in the last listing (not stored: unknown after a server start) */
const panePids = new Map();

/** Background job id → the session it ran in the last listing */
const jobSessions = new Map();

/** /clear gives a job a new session id; its row names only that one and the original */
function trackJobSession({ id, sessionId, sessionIds = [] }) {
  if (!sessionId) return;
  // unknown since the server started: the job's id is the head of its original session id
  const from = jobSessions.get(id) ?? sessionIds.find((s) => s.startsWith(id));
  jobSessions.set(id, sessionId);
  if (from && from !== sessionId) ptyEvents.emit('pane-session-moved', { from, to: sessionId });
}

/**
 * Records the session of every running pane in `rows` (the listing) and returns `rows` with a
 * resume row for each recorded pane that runs nothing now (`livePanes`: panes with an agent PTY).
 * Only live panes are recorded: a listing that began before a Stop must not bring the pane back.
 */
export function withResumablePanes(rows, livePanes) {
  const known = load();
  let changed = false;
  for (const row of rows) {
    if (row.kind === 'background') trackJobSession(row);
    if (row.kind !== 'interactive' || !row.sessionId || !row.pid) continue;
    if (!row.paneId || !livePanes.has(row.paneId) || ended.has(row.paneId)) continue;
    const lastPid = panePids.get(row.paneId) ?? row.pid;
    panePids.set(row.paneId, row.pid);
    const entry = {
      id: row.id,
      harness: row.ptyCommand === 'omp' ? 'omp' : 'claude',
      sessionId: row.sessionId,
      cwd: row.cwd,
      name: row.name,
    };
    if (JSON.stringify(known[row.paneId]) === JSON.stringify(entry)) continue;
    const prev = known[row.paneId];
    // /clear gives the pane a new session id: others (btwStore) chain the old one to it. Another
    // process is a new agent in the pane, no continuation.
    if (
      lastPid === row.pid &&
      prev?.harness === 'claude' &&
      entry.harness === 'claude' &&
      prev.sessionId !== entry.sessionId
    ) {
      ptyEvents.emit('pane-session-moved', { from: prev.sessionId, to: entry.sessionId });
    }
    known[row.paneId] = entry;
    changed = true;
  }
  if (changed) save();
  // its PTY is gone: a new agent in the pane is recorded again
  for (const paneId of ended) if (!livePanes.has(paneId)) ended.delete(paneId);
  const out = [...rows];
  for (const [paneId, entry] of Object.entries(known)) {
    if (livePanes.has(paneId) || out.some((row) => row.paneId === paneId)) continue;
    // omp lists its ended sessions: that row names the pane; Claude lists live ones only
    const ended = out.findIndex((row) => row.sessionId === entry.sessionId && !row.pid);
    if (ended >= 0) out[ended] = { ...out[ended], paneId };
    else out.push(resumeRow(paneId, entry));
  }
  return out;
}
