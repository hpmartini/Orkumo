/**
 * Delivery probe: what the delivery queue must know about a target before it types a message
 * into it — an agent pane or a Claude background job.
 *
 * The probe answers four questions per target:
 * - `running`: is there something to type into? (the pane's agent terminal, the job's process)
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
 * A target whose state cannot be read is not an idle target: a failing row listing fails the
 * probe (the queue keeps the messages and tries again) and a pane whose row is missing counts as
 * working. The rows are listed once per round, not once per target.
 *
 * Everything around the probe is injected (the rows, the PTYs, the transcript locator, the clock
 * and the file access), so the probe runs without a harness.
 */
import fsp from 'fs/promises';
import { paneIdOf } from '../../config/ptyEnv.js';
import { IDLE_STOPS } from './ompSessions.js';
import { isTurnActive } from './agentService.js';
import { TRANSCRIPT_READERS } from './chatTranscripts.js';

/**
 * A pane without a row (pi, an unknown harness, a row not listed yet) counts as working while its
 * terminal printed this recently (the same window as handoffReset.js).
 */
const PTY_QUIET_MS = 3000;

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
 * The harness of a pane whose row is missing: the command its terminal runs names it. A pane
 * without a row is not an unknown harness then - it is a known one whose state we cannot read.
 */
const harnessOfPty = (pty) => {
  const command =
    String(pty?.shell ?? '')
      .split('/')
      .pop()
      ?.toLowerCase() ?? '';
  if (!command) return null;
  if (command.includes('omp')) return 'omp';
  if (command.includes('claude')) return 'claude';
  return null;
};

/**
 * Does the row run a turn right now?
 * - a Claude job: `agentService.isTurnActive` decides — `tempo` is the live turn signal, `status`
 *   the fallback for a job file without it, and a finished job (`state: 'done'`) or an idle one
 *   runs no turn.
 * - a Claude terminal or app session: its `status`. A row that names its `turn` tells a running
 *   turn from a background task that outlives it (`turn: 'idle'`): the status stays `busy` then.
 * - omp: its status or its display state.
 */
const busyOf = (row, harness) => {
  if (row.kind === 'background') return isTurnActive(row, row.state);
  if (harness === 'omp') return row.status === 'busy' || row.displayState === 'working';
  if (row.turn !== undefined && row.turn !== null) {
    return row.status === 'busy' && row.turn !== 'idle';
  }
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
const isClaudeTurnEnd = (record) =>
  record.type === 'system' &&
  (record.subtype === 'turn_duration' || record.subtype === 'stop_hook_summary');

/** omp's turn-end marker: an assistant message that stopped (research §5.4) */
const isOmpTurnEnd = (record) =>
  record.type === 'message' &&
  record.message?.role === 'assistant' &&
  IDLE_STOPS.has(record.message?.stopReason);

/** A Claude record that ran a turn: the prompt or the answer of the agent */
const CLAUDE_ACTIVITY = /"type"\s*:\s*"(?:user|assistant)"/;

/** The bytes of a transcript that are read at once: a big file must not block the server */
const CHUNK_BYTES = 1024 * 1024;

/** The record of a JSONL line; null when the line is broken */
const parseRecord = (line) => {
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    return null;
  }
  return record && typeof record === 'object' ? record : null;
};

/**
 * The turn ends of a Claude transcript: `system`/`turn_duration` and `system`/`stop_hook_summary`
 * (a short turn writes no `turn_duration`, research §5.4). Both markers of one turn count once:
 * a turn end counts only when a user or assistant record ran before it.
 */
const countClaudeTurns = (state, line) => {
  let counted = 0;
  if (line.includes('turn_duration') || line.includes('stop_hook_summary')) {
    const record = parseRecord(line);
    if (record && isClaudeTurnEnd(record) && state.activity) {
      state.activity = false;
      counted = 1;
    }
  }
  // a record that ran a turn counts as activity, too when its text names a turn marker
  if (!counted && CLAUDE_ACTIVITY.test(line)) state.activity = true;
  return counted;
};

/** The turn ends of an omp transcript: the assistant message that stopped */
const countOmpTurns = (line) => {
  if (!line.includes('stopReason')) return 0;
  const record = parseRecord(line);
  return record && isOmpTurnEnd(record) ? 1 : 0;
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
 * @param {(paneId: string) => boolean} [deps.paneHasAgentPty] the pane has an agent terminal to type into (ptyService.paneHasAgentPty)
 * @param {(harness: string, sessionId: string, context: {cwd: string|null, jobId: string|null}) => Promise<string|null>} [deps.locate] the transcript of a session
 * @param {() => number} [deps.now] the clock in milliseconds
 * @param {(file: string) => Promise<{size: number, ino: number}|null>} [deps.statFile] size and identity of a file
 * @param {(file: string, offset: number, length: number) => Promise<Buffer>} [deps.readRange] the bytes of a file
 * @param {number} [deps.rowsCacheMs] how long the listed rows are reused (the pump reads them once per round)
 */
export function createDeliveryProbe({
  listRows,
  ptySessions,
  paneHasAgentPty,
  locate = defaultLocate,
  now = Date.now,
  statFile = defaultStatFile,
  readRange = defaultReadRange,
  rowsCacheMs = 1000,
}) {
  /** target key -> the counter state of its transcript */
  const states = new Map();
  /** the rows of the last listing */
  let rowsCache = null;

  /**
   * The agent rows. The pump reads them once per round, not once per target: the listing spawns
   * the Claude CLI, which must not run for every target and every second. A failing listing is
   * no row: the probe fails, so the queue keeps the messages and tries again.
   */
  const rowsOf = async () => {
    const at = now();
    if (rowsCache && at - rowsCache.at < rowsCacheMs) return rowsCache.rows;
    const rows = (await listRows()) ?? [];
    // the rows are reused until the next round begins or the cache is too old
    rowsCache = { at: now(), rows };
    return rows;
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
      activity: false,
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
      state.activity = false;
    } else if (state.sessionId !== sessionId) {
      // The row names another session of the same file: the turns counted so far become the base
      // and the counting goes on where it stopped.
      state.base += state.count;
      state.count = 0;
    }
    state.file = file;
    state.ino = stat.ino ?? null;
    state.sessionId = sessionId;

    // The transcript is read in chunks: a transcript of hundreds of megabytes must not be read,
    // copied and parsed in one piece.
    while (state.offset < stat.size) {
      const length = Math.min(CHUNK_BYTES, stat.size - state.offset);
      const chunk = await readRange(file, state.offset, length).catch(() => null);
      if (!chunk || !chunk.length) break;
      state.offset += chunk.length;
      for (const line of takeLines(state, chunk)) {
        state.count += harness === 'omp' ? countOmpTurns(line) : countClaudeTurns(state, line);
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

  /**
   * Is there something to type into? A pane has an agent terminal - the server types into the
   * held agent PTY of the pane, not into any terminal that happens to have its name.
   */
  const runningOf = (target, row, ptys) => {
    if (target.via !== 'pane') return !!row?.pid;
    if (typeof paneHasAgentPty === 'function') return !!paneHasAgentPty(target.paneId);
    return ptys.some((s) => paneIdOf(s.id) === target.paneId);
  };

  const probe = async (target) => {
    const [rows, ptys] = await Promise.all([rowsOf(), ptysOf()]);
    const row = rowOf(rows, target);

    const pty =
      target.via === 'pane'
        ? (ptys
            .filter((s) => paneIdOf(s.id) === target.paneId)
            .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0] ?? null)
        : null;

    // A pane whose row is missing: the command its terminal runs names the harness. Its state is
    // unknown then - it counts as working, so no text goes into a dialog we cannot see.
    const harness = row ? harnessOf(row) : harnessOfPty(pty);
    const known = harness === 'claude' || harness === 'omp';

    return {
      running: runningOf(target, row, ptys),
      // a pane without a row (pi, an unknown harness, a row not listed yet) counts as busy while
      // its terminal prints; a known harness whose row is missing counts as busy at all
      busy: !row
        ? known
          ? true
          : !!(pty?.outputAt && now() - pty.outputAt < PTY_QUIET_MS)
        : busyOf(row, harness),
      dialog: known ? dialogOf(row) : false,
      turns: known ? await turnsOf(target, row, harness) : null,
    };
  };

  /**
   * The pump starts a round: the rows are listed again, once for the whole round. Without it the
   * listed rows would be a second old when the round takes a while.
   */
  probe.beginRound = () => {
    rowsCache = null;
  };

  return probe;
}
