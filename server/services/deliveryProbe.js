/**
 * Delivery probe: what the delivery queue must know about a target before it types a message
 * into it — an agent pane or a Claude background job.
 *
 * The probe answers four questions per target:
 * - `running`: is there something to type into? (the pane's PTY, the job's process)
 * - `busy`: does the target run a turn right now? A message typed into a running turn does not
 *   become its own turn: Claude absorbs it into the running turn (`absorbed_mid_turn`), omp
 *   steers it into the turn (research §0, §5.2b) — so the queue holds the message until the turn
 *   ended.
 * - `dialog`: does the target wait for an answer in a dialog? Typing there would answer the
 *   dialog instead of delivering the message (research §6.4).
 * - `turns`: how many turns the target has finished. The count is read from the transcript's
 *   turn-end markers and grows with every finished turn; it is the queue's proof that the turn a
 *   delivery started has ended (research §5.4).
 *
 * Everything around the probe is injected (the rows, the PTYs, the transcript locator, the clock
 * and the file access), so the probe runs without a harness.
 */
import fsp from 'fs/promises';
import { paneIdOf } from '../../config/ptyEnv.js';
import * as ompSessions from './ompSessions.js';
import { TRANSCRIPT_READERS } from './chatTranscripts.js';

/**
 * A pane without a row (pi, an unknown harness, a row not listed yet) counts as working while its
 * terminal printed this recently (the same window as handoffReset.js).
 */
const PTY_QUIET_MS = 3000;

/**
 * omp ends a turn with one of these stop reasons (research §5.4). The set is
 * `ompSessions.IDLE_STOPS` when that module exports it; the list below is the same set.
 */
const IDLE_STOPS = new Set(ompSessions.IDLE_STOPS ?? ['stop', 'aborted', 'error', 'length']);

/** The transcript of a session, following a session switch; null when there is none */
const defaultLocate = async (harness, sessionId, { cwd, jobId } = {}) => {
  const reader = TRANSCRIPT_READERS[harness];
  if (!reader || !sessionId) return null;
  try {
    // A session switch (/clear, omp /new) writes a new session id into the same terminal; the
    // locator follows it (the same call as handoffReset.js's defaultLocate).
    const locator = reader.locate?.(sessionId, {}) ?? null;
    const current = typeof locator === 'function' ? locator() : null;
    const file = await reader.findTranscript(current || sessionId, cwd);
    if (file) return file;
    // a job without a session id writes the transcript of its job id
    if (jobId && jobId !== sessionId) {
      return (await reader.findTranscript(jobId, cwd)) ?? null;
    }
    return null;
  } catch {
    return null;
  }
};

/** Size and identity of a file; null when it does not exist */
const defaultStatFile = async (file) => {
  try {
    const stat = await fsp.stat(file);
    return { size: stat.size, ino: stat.ino };
  } catch {
    return null;
  }
};

/** The bytes of a file from `offset` on; fewer when the file is shorter */
const defaultReadRange = async (file, offset, length) => {
  const handle = await fsp.open(file, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, offset);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
};

/**
 * The harness of a row: an explicit `harness`, else omp's `ptyCommand`, else Claude (the rows of
 * `claude agents --json` name no command). null when the row names no harness we can read.
 */
const harnessOf = (row) => {
  if (!row) return null;
  if (row.harness) return row.harness;
  if (row.ptyCommand === 'omp') return 'omp';
  if (row.ptyCommand && row.ptyCommand !== 'claude') return null;
  return 'claude';
};

/**
 * Does the row run a turn right now?
 * - a Claude job: `tempo` is the live turn signal, `status` the fallback for a job file without
 *   it, and a finished job (`state: 'done'`) or an idle one runs no turn. This mirrors
 *   agentService.isTurnActive, which is not exported.
 * - a Claude terminal or app session: its `status`.
 * - omp: its status or its display state.
 */
const busyOf = (row, harness) => {
  if (row.kind === 'background') {
    if (row.state === 'done' || row.status === 'idle') return false;
    return row.tempo ? row.tempo === 'active' : row.status === 'busy';
  }
  if (harness === 'omp') return row.status === 'busy' || row.displayState === 'working';
  return row.status === 'busy';
};

/**
 * Does the row wait for an answer in a dialog? Claude names the reason in `waitingFor`
 * ("permission prompt", "input needed"), omp in `waitingFor: 'ask'` (research §6.4). A job names
 * its dialog in `waitingFor` alone; an empty one is no dialog.
 */
const dialogOf = (row) => {
  if (!row) return false;
  const waiting = !!row.waitingFor;
  if (row.kind === 'background') return waiting;
  return row.status === 'waiting' || waiting;
};

/** The session a row writes its transcript for; a job without one writes the job's transcript */
const sessionIdOf = (row) => {
  if (!row) return null;
  if (row.sessionId) return row.sessionId;
  return row.kind === 'background' ? row.id : null;
};

/** The row of a target: the pane's session, or the background job with that id */
const rowOf = (rows, target) => {
  if (target.via === 'pane') {
    return (
      rows.find(
        (r) => r.paneId === target.paneId && (r.kind === 'interactive' || r.kind === 'app')
      ) ??
      // a background job that runs in this pane (handoffReset.js looks for it the same way)
      rows.find((r) => r.kind === 'background' && r.id === target.paneId) ??
      null
    );
  }
  return rows.find((r) => r.kind === 'background' && r.id === target.id) ?? null;
};

/** The key of a target's counter state (the same shape as deliveryQueue's target key) */
const stateKey = (target) => (target.via === 'pane' ? `pane:${target.paneId}` : `job:${target.id}`);

/** Claude's turn-end marker: `system`/`turn_duration` (research §5.4) */
const isClaudeTurnEnd = (record) => record.type === 'system' && record.subtype === 'turn_duration';

/** omp's turn-end marker: an assistant message that stopped (research §5.4) */
const isOmpTurnEnd = (record) =>
  record.type === 'message' &&
  record.message?.role === 'assistant' &&
  IDLE_STOPS.has(record.message?.stopReason);

/** One JSONL line → a turn end? A broken line is no turn */
const countsTurn = (harness, line) => {
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    return false;
  }
  if (!record || typeof record !== 'object') return false;
  return harness === 'omp' ? isOmpTurnEnd(record) : isClaudeTurnEnd(record);
};

/**
 * Splits the bytes read into complete lines and keeps the incomplete last line for the next
 * read: a harness writes its records line by line, a half-written record is no turn yet.
 */
const takeLines = (state, chunk) => {
  const buffer = Buffer.concat([state.tail, chunk]);
  const lastBreak = buffer.lastIndexOf(0x0a);
  const complete = lastBreak === -1 ? Buffer.alloc(0) : buffer.subarray(0, lastBreak + 1);
  state.tail = lastBreak === -1 ? buffer : buffer.subarray(lastBreak + 1);
  return complete
    .toString('utf-8')
    .split('\n')
    .filter((line) => line.trim());
};

/**
 * @param {object} deps
 * @param {() => Promise<object[]>} deps.listRows the agent rows (agentService.currentSessions)
 * @param {() => object[]} deps.ptySessions the PTY sessions (getAllPtySessions)
 * @param {(harness: string, sessionId: string, context: {cwd: string|null, jobId: string|null}) => Promise<string|null>} [deps.locate] the transcript of a session
 * @param {() => number} [deps.now] the clock in milliseconds
 * @param {(file: string) => Promise<{size: number, ino: number}|null>} [deps.statFile] size and identity of a file
 * @param {(file: string, offset: number, length: number) => Promise<Buffer>} [deps.readRange] the bytes of a file
 */
export function createDeliveryProbe({
  listRows,
  ptySessions,
  locate = defaultLocate,
  now = Date.now,
  statFile = defaultStatFile,
  readRange = defaultReadRange,
}) {
  /** target key -> the counter state of its transcript */
  const states = new Map();

  const rowsOf = async () => {
    try {
      return (await listRows()) ?? [];
    } catch {
      // a failing listing is no row: the probe reports what it can
      return [];
    }
  };

  const ptysOf = async () => {
    try {
      return (await ptySessions()) ?? [];
    } catch {
      return [];
    }
  };

  /**
   * The finished turns of a target, counted from the turn-end markers of its transcript. The
   * count only grows: a new file (a session switch, /clear or omp /new) counts from zero, but
   * the turns of the old file stay the base of the new one, so the queue's `turns > turns0`
   * comparison keeps working.
   */
  const countTurns = async (key, harness, file, sessionId) => {
    const state = states.get(key) ?? {
      base: 0,
      count: 0,
      offset: 0,
      tail: Buffer.alloc(0),
      file: null,
      ino: null,
      sessionId: null,
    };
    states.set(key, state);

    const stat = await statFile(file).catch(() => null);
    if (!stat) return null;

    const otherFile = state.file !== file;
    const otherIdentity = state.ino !== null && stat.ino !== null && stat.ino !== state.ino;
    const shrunk = stat.size < state.offset;
    if (otherFile || otherIdentity || shrunk) {
      // A new transcript (a session switch: /clear, omp /new) counts from zero, but the turns of
      // the old file stay the base of the new one, so the count never shrinks.
      state.base += state.count;
      state.count = 0;
      state.offset = 0;
      state.tail = Buffer.alloc(0);
    } else if (state.sessionId !== sessionId) {
      // The row names another session of the same file: the turns counted so far become the base
      // and the counting goes on where it stopped.
      state.base += state.count;
      state.count = 0;
    }
    state.file = file;
    state.ino = stat.ino ?? null;
    state.sessionId = sessionId;

    if (stat.size > state.offset) {
      const chunk = await readRange(file, state.offset, stat.size - state.offset).catch(() => null);
      if (chunk && chunk.length) {
        state.offset += chunk.length;
        for (const line of takeLines(state, chunk)) {
          if (countsTurn(harness, line)) state.count += 1;
        }
      }
    }
    return state.base + state.count;
  };

  const turnsOf = async (target, row, harness) => {
    const sessionId = sessionIdOf(row);
    if (!sessionId) return null;
    let file = null;
    try {
      file = await locate(harness, sessionId, {
        cwd: row?.cwd ?? null,
        jobId: row?.kind === 'background' ? row.id : null,
      });
    } catch {
      file = null;
    }
    if (!file) return null;
    return countTurns(stateKey(target), harness, file, sessionId);
  };

  return async (target) => {
    const [rows, ptys] = await Promise.all([rowsOf(), ptysOf()]);
    const row = rowOf(rows, target);
    const harness = harnessOf(row);
    const known = harness === 'claude' || harness === 'omp';

    const pty =
      target.via === 'pane'
        ? (ptys
            .filter((s) => paneIdOf(s.id) === target.paneId)
            .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0] ?? null)
        : null;

    return {
      running: target.via === 'pane' ? !!pty : !!row?.pid,
      // a pane without a row (pi, an unknown harness, a row not listed yet) counts as busy while
      // its terminal prints
      busy: known ? busyOf(row, harness) : !!(pty?.outputAt && now() - pty.outputAt < PTY_QUIET_MS),
      dialog: known ? dialogOf(row) : false,
      turns: known ? await turnsOf(target, row, harness) : null,
    };
  };
}
