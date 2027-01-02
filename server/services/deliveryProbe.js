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
 * probe (the queue keeps the messages and tries again), a listing that lacks the rows of the
 * target fails it too (the agent may well run - only its listing failed) and a pane whose row is
 * missing counts as working when its terminal runs a harness we know - its state is unknown then.
 * A pane of an unknown harness (pi) counts as busy while its terminal prints. The rows are listed
 * once per round, not once per target.
 *
 * Everything around the probe is injected (the rows, the PTYs, the transcript locator, the clock
 * and the file access), so the probe runs without a harness.
 */
import fsp from 'fs/promises';
import { paneIdOf } from '../../config/ptyEnv.js';
import { IDLE_STOPS, readTurnState } from './ompSessions.js';
import { isTurnActive } from './agentService.js';
import { TRANSCRIPT_READERS } from './chatTranscripts.js';

/**
 * A pane without a row (pi, an unknown harness, a row not listed yet) counts as working while its
 * terminal printed this recently (the same window as handoffReset.js).
 */
const PTY_QUIET_MS = 3000;

/** The transcript of a session, following a session switch; null when there is none */
export const defaultLocate = async (harness, sessionId, { cwd, jobId } = {}) => {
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
 * The terminal of a pane whose command names the harness: the newest one of the pane that runs a
 * harness we know. A plain terminal of the pane says nothing about the agent (review R1).
 */
const agentPtyOf = (ptys, paneId) => {
  const ofPane = ptys.filter((s) => paneIdOf(s.id) === paneId);
  const named = ofPane.filter((s) => harnessOfPty(s) !== null);
  const pool = named.length > 0 ? named : ofPane;
  return pool.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0] ?? null;
};

/**
 * Does the row run a turn right now?
 * - a Claude job: `agentService.isTurnActive` decides — `tempo` is the live turn signal, `status`
 *   the fallback for a job file without it, and a finished job (`state: 'done'`) or an idle one
 *   runs no turn, unless its transcript shows one (`turn: 'working'`). A job that asks for an answer (`state: 'blocked'`) waits inside its open turn:
 *   that turn is not over, so the queue holds its messages until the answer came.
 * - a Claude terminal or app session: its `status`. A row that names its `turn` tells a running
 *   turn from a background task that outlives it (`turn: 'idle'`): the status stays `busy` then.
 * - omp: its status or its display state.
 */
const busyOf = (row, harness) => {
  if (row.kind === 'background') {
    // `isTurnActive` counts the display states, where a blocked job waits for the user; the queue
    // asks for the turn, and the turn of a blocked job is open and waits for its answer - unless
    // the job idles at its prompt (an idle status, or a turn the transcript saw end): that reply
    // is the very message it waits for
    if (row.state === 'blocked') return row.turn !== 'idle' && row.status !== 'idle';
    // a finished job that got a new prompt keeps `state: 'done'`; its transcript shows the open turn
    if (row.state === 'done' && row.turn === 'working') return row.status === 'busy';
    return isTurnActive(row, row.state);
  }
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
export const sessionIdOf = (row) => {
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

/**
 * The half of the listing the state of a target comes from: a background job is a Claude job, a
 * pane of a known harness is listed by that harness. null for a pane of an unknown harness (pi):
 * no listing names it, its state comes from its terminal.
 */
const halfOf = (target, harness) => {
  if (target.via !== 'pane') return 'claude';
  if (harness === 'claude') return 'claude';
  if (harness === 'omp') return 'omp';
  return null;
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

/**
 * Claude's marker of a turn that was stopped with Esc: it writes no end marker then (Claude
 * skips the stop hooks), so the interrupt record itself is the end of the turn (review N1).
 */
const INTERRUPTED = '[Request interrupted by user';

/** The text of a Claude record's content: a string or the blocks of a message */
const contentText = (content) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((block) => (typeof block?.text === 'string' ? block.text : '')).join('')
      : '';

/**
 * Claude's record of a turn that was stopped with Esc (it writes no end marker then). The marker
 * starts the text of the record: a prompt that only quotes it is no interrupt (review S3).
 */
const isClaudeInterrupt = (record) =>
  record.type === 'user' &&
  contentText(record.message?.content).trimStart().startsWith(INTERRUPTED);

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
 * a turn end counts only when a user or assistant record ran before it. A turn that was stopped
 * with Esc writes no marker at all - its interrupt record is the end (review N1).
 */
const countClaudeTurns = (state, line) => {
  let counted = 0;
  if (line.includes('turn_duration') || line.includes('stop_hook_summary')) {
    const record = parseRecord(line);
    if (record && isClaudeTurnEnd(record) && state.activity) {
      state.activity = false;
      counted = 1;
    }
  } else if (line.includes(INTERRUPTED)) {
    const record = parseRecord(line);
    if (record && isClaudeInterrupt(record) && state.activity) {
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
 * The rows of the delivery probe: the whole listing, or - when it fails - the rows of the omp
 * panes alone. A Claude CLI that is missing or times out must not blind the omp panes (the
 * tolerance of refreshSessions): their rows are listed on their own then.
 *
 * The listing names the halves it lacks: without the Claude rows nothing can be said about a
 * Claude target - its state cannot be read (review S1).
 *
 * @param {object} deps
 * @param {() => Promise<object[]>} deps.listAll the whole listing (agentService.currentSessions)
 * @param {() => Promise<object[]>} deps.listOmp the rows of the omp panes alone
 * @param {{warn?: Function}} [deps.log] where the failure of the listing is reported
 * @returns {() => Promise<{rows: object[], missing: string[]}>} the rows of the agents
 */
export function createRowLister({ listAll, listOmp, log = console }) {
  // the failure is reported once per streak: the pump asks every second while a message waits
  let failed = false;
  return async () => {
    try {
      const rows = (await listAll()) ?? [];
      failed = false;
      return { rows, missing: [] };
    } catch (error) {
      if (!failed) {
        failed = true;
        log.warn?.(
          `delivery probe: the agent listing failed (${error.message}), the omp rows are used`
        );
      }
      let rows = [];
      const missing = ['claude'];
      try {
        rows = (await listOmp()) ?? [];
      } catch {
        // the omp rows are missing too: nothing can be said about an omp target either
        missing.push('omp');
      }
      return { rows, missing };
    }
  };
}

/**
 * @param {object} deps
 * @param {() => Promise<{rows: object[], missing?: string[]}>} deps.listRows the agent rows and
 *   the halves the listing lacks (agentService.currentSessions, see createRowLister)
 * @param {() => object[]} deps.ptySessions the PTY sessions (getAllPtySessions)
 * @param {(paneId: string) => boolean} [deps.paneHasAgentPty] the pane has an agent terminal to type into (ptyService.paneHasAgentPty)
 * @param {(harness: string, sessionId: string, context: {cwd: string|null, jobId: string|null}) => Promise<string|null>} [deps.locate] the transcript of a session
 * @param {() => number} [deps.now] the clock in milliseconds
 * @param {(file: string) => Promise<{size: number, ino: number}|null>} [deps.statFile] size and identity of a file
 * @param {(file: string, offset: number, length: number) => Promise<Buffer>} [deps.readRange] the bytes of a file
 * @param {number} [deps.rowsCacheMs] how long the listed rows are reused - the rows cannot be
 *   fresher than the last refresh of the watcher (2.5 s), so they are reused that long
 */
export function createDeliveryProbe({
  listRows,
  ptySessions,
  paneHasAgentPty,
  locate = defaultLocate,
  now = Date.now,
  statFile = defaultStatFile,
  readRange = defaultReadRange,
  rowsCacheMs = 2500,
}) {
  /** target key -> the counter state of its transcript */
  const states = new Map();
  /** the listing of the last round: its rows and the halves it lacks */
  let rowsCache = null;

  /**
   * The agent rows. The pump reads them once per round, not once per target: the listing spawns
   * the Claude CLI, which must not run for every target and every second. A failing listing is
   * no row: the probe fails, so the queue keeps the messages and tries again.
   */
  const rowsOf = async () => {
    const at = now();
    if (rowsCache && at - rowsCache.at < rowsCacheMs) return rowsCache;
    const listing = (await listRows()) ?? {};
    // the rows are reused until the cache is too old
    rowsCache = { at: now(), rows: listing.rows ?? [], missing: listing.missing ?? [] };
    return rowsCache;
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

  const transcriptOf = async (row, harness) => {
    const sessionId = sessionIdOf(row);
    if (!sessionId) return null;
    try {
      return await locate(harness, sessionId, {
        cwd: row?.cwd ?? null,
        jobId: row?.kind === 'background' ? row.id : null,
      });
    } catch {
      return null;
    }
  };

  const turnsOf = async (target, row, harness, file) => {
    if (!file) return null;
    return countTurns(stateKey(target), harness, file, sessionIdOf(row));
  };

  /**
   * Does the transcript of a running omp session end in an open ask form? The rows lag the file
   * by a listing (the cache, the watcher): a message typed in that moment would land in the form
   * and corrupt its answer. The turn state of the file is cached per size and mtime, so asking
   * every round is cheap.
   */
  const askOpenIn = async (row, harness, file) => {
    if (harness !== 'omp' || !row?.pid || !file) return false;
    const stat = await fsp.stat(file).catch(() => null);
    if (!stat) return false;
    return (await readTurnState(file, stat.size, stat.mtimeMs).catch(() => null)) === 'asking';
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
    const [listing, ptys] = await Promise.all([rowsOf(), ptysOf()]);
    const rows = listing.rows;
    const row = rowOf(rows, target);

    const pty = target.via === 'pane' ? agentPtyOf(ptys, target.paneId) : null;

    // A pane whose row is missing: the command its terminal runs names the harness. Its state is
    // unknown then - it counts as working, so no text goes into a dialog we cannot see.
    const harness = row ? harnessOf(row) : harnessOfPty(pty);
    const known = harness === 'claude' || harness === 'omp';

    // The listing lacks the rows of this target: its state cannot be read, so the probe fails and
    // the queue keeps the messages (review S1) - a job is not a dead agent.
    const half = halfOf(target, harness);
    if (half && listing.missing.includes(half)) {
      throw new Error(`the ${half} rows are missing: the state of the target cannot be read`);
    }

    const file = known ? await transcriptOf(row, harness) : null;
    return {
      running: runningOf(target, row, ptys),
      // a pane without a row (pi, an unknown harness, a row not listed yet) counts as busy while
      // its terminal prints; a known harness whose row is missing counts as busy at all
      busy: !row
        ? known
          ? true
          : !!(pty?.outputAt && now() - pty.outputAt < PTY_QUIET_MS)
        : busyOf(row, harness),
      dialog: known ? dialogOf(row) || (await askOpenIn(row, harness, file)) : false,
      turns: known ? await turnsOf(target, row, harness, file) : null,
    };
  };

  return probe;
}
