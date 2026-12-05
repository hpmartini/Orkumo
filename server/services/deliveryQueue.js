/**
 * Delivery queue: one FIFO per agent target (a pane or a background job).
 *
 * A message is typed into the target only when the target runs no turn, has no message waiting
 * and no earlier delivery is still waiting for its turn to end. Otherwise it waits in the queue
 * until that turn ended, so the harness reads one message per turn instead of a block of text.
 *
 * The queue is persisted in `<data>/delivery-queue.json` (atomically, tmp + rename) so a server
 * restart continues the queues and keeps the turn the agent is in. The store stays small: a
 * message that was delivered or dropped keeps only a preview of its text, and a target nobody
 * waits for that saw no message for `historyMaxAgeMs` is forgotten with its history.
 *
 * A target that waits for an answer in a dialog is not typed into: the text would answer the
 * dialog instead of arriving as a message. Its waiting messages report `blocked: 'dialog'`. An
 * explicit answer (`source: 'answer'`) is the exception: it is meant for that dialog, so it goes
 * in while the dialog waits - ahead of the messages that are already waiting, which keep their
 * place - and it does not end the turn the target is in. Every other message waits for the
 * dialog to end - a report (`source: 'report'`) must not answer a permission prompt.
 *
 * A target that cannot be typed into (its terminal is not attached after a server restart) is no
 * error: the message stays and waits for the target, like a target that runs nothing.
 *
 * A target whose state cannot be read (the probe fails) waits like that too - but not forever:
 * after `goneMs` its messages are dropped with the reason "agent state unreadable", so a broken
 * listing shows what it did instead of holding the messages silently.
 *
 * `start()` resumes the pumping of the persisted queues after a server restore, `stop()` stops it
 * again; the queues stay on disk either way.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

/** A pane is addressed by its pane id, a background job by its job id. */
export const targetKey = (target) =>
  target.via === 'pane' ? `pane:${target.paneId}` : `job:${target.id}`;

/**
 * A delivery that cannot reach its target: the pane's agent terminal is not attached (a server
 * restart before the holder came back). The queue keeps the message and waits for the target
 * instead of dropping it.
 */
export class TargetNotConnectedError extends Error {
  constructor(message = 'the target is not connected') {
    super(message);
    this.name = 'TargetNotConnectedError';
    this.code = 'TARGET_NOT_CONNECTED';
  }
}

/** Whether a failed delivery means "the target is not there" (see TargetNotConnectedError). */
export const isTargetNotConnected = (error) => error?.code === 'TARGET_NOT_CONNECTED';

/**
 * A message was typed into the target, but its transcript does not show it (`confirm`): it is not
 * delivered. `outcome` is 'absent' (nothing arrived) or 'partial' (it arrived cut off).
 */
export class NotConfirmedError extends Error {
  constructor(outcome) {
    super(
      outcome === 'partial'
        ? 'the message arrived cut off in the target transcript'
        : 'the message did not show up in the target transcript'
    );
    this.name = 'NotConfirmedError';
    this.code = 'NOT_CONFIRMED';
    this.outcome = outcome;
  }
}

const STORE_VERSION = 1;

/** A message that was delivered or dropped keeps this much of its text in the history */
const HISTORY_TEXT_MAX = 500;

/**
 * The idle polls after which a turn is over even when the turn counter does not grow: a turn
 * that was stopped with Esc writes no end marker, so the counter stays (review N1).
 */
const IDLE_EDGE_POLLS = 5;

/** The start of a text for the history; a character is not cut in half */
const previewOf = (text) => {
  if (typeof text !== 'string' || text.length <= HISTORY_TEXT_MAX) return text;
  const last = text.charCodeAt(HISTORY_TEXT_MAX - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? HISTORY_TEXT_MAX - 1 : HISTORY_TEXT_MAX;
  return `${text.slice(0, end)}…`;
};

export function createDeliveryQueue({
  file,
  probe,
  deliver,
  onChange = () => {},
  // Blockade signals (blockadeReports.js): the messages of a target were dropped because it is
  // gone or unreadable, and a target got a message
  onGone = () => {},
  onDelivered = () => {},
  // Receipt (deliveryConfirm.js): `applies(target, record)` names the messages that need one,
  // `mark`/`wait` look for the message in the target transcript, `resubmit` presses Enter alone.
  // Without it a typed message counts as delivered (the panes: their PTY is Orkumo's own).
  confirm = null,
  maxAttempts = 3,
  retryMs = 5000,
  now = Date.now,
  pollMs = 1000,
  startGraceMs = 20000,
  goneMs = 60000,
  historyMax = 50,
  historyMaxAgeMs = 7 * 24 * 60 * 60 * 1000,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  log = console,
}) {
  /**
   * key -> { key, target, held: record[], inFlight, notRunningSince, notConnectedSince,
   *          notReadableSince, idlePolls, blocked, lastProbe }
   *
   * `idlePolls` counts the polls since the last busy one. It belongs to the target, not to the
   * in-flight message, so the in-flight message keeps the shape { id, at, turns0, sawBusy }.
   * `notConnectedSince` marks the moment the target could not be typed into (its terminal is not
   * attached); `notReadableSince` the moment its state could not be read (the probe failed);
   * `blocked` names the reason its messages wait ('dialog'); `lastProbe` keeps what the last probe
   * read ({ running, busy, dialog }) for `stalled`, in memory only.
   */
  const targets = new Map();
  /** key -> record[] (delivered/dropped), capped at historyMax */
  const histories = new Map();
  /** id -> record (held, delivered or dropped) */
  const records = new Map();
  /** key -> promise tail, serializes the submissions of one target */
  const chains = new Map();
  /** key -> how many submissions and pump steps of the target are queued or running */
  const pending = new Map();

  let timer = null;
  let timerSet = false;
  let started = false;
  let pumping = false;
  let seq = 0;

  const iso = (ts) => new Date(ts).toISOString();
  const newId = () =>
    `${now().toString(36)}-${(seq++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  const hashOf = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
  /** True when `token` is the one whose hash `record` stores (constant time) */
  const tokenMatches = (record, token) => {
    if (!record.withdrawHash || typeof token !== 'string' || !token) return false;
    const a = Buffer.from(hashOf(token), 'hex');
    const b = Buffer.from(record.withdrawHash, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };

  const getTarget = (key, target) => {
    let entry = targets.get(key);
    if (!entry) {
      entry = {
        key,
        target,
        held: [],
        inFlight: null,
        notRunningSince: null,
        notConnectedSince: null,
        notReadableSince: null,
        idlePolls: 0,
        blocked: null,
        lastProbe: null,
      };
      targets.set(key, entry);
    } else if (target) {
      entry.target = target;
    }
    return entry;
  };

  const pushHistory = (record) => {
    // The agent has the whole message: the history only shows what it was, a preview is enough.
    // A dropped message never reached the agent: its whole text stays (`orkumo inbox <id>`).
    if (record.state !== 'dropped') record.text = previewOf(record.text);
    const list = histories.get(record.key) || [];
    list.push(record);
    while (list.length > historyMax) {
      const gone = list.shift();
      records.delete(gone.id);
    }
    histories.set(record.key, list);
  };

  const markDelivered = (record) => {
    record.state = 'delivered';
    record.deliveredAt = iso(now());
    pushHistory(record);
    notify(onDelivered, record.key);
  };

  /** A signal handler must never break the queue */
  const notify = (handler, value) => {
    try {
      handler(value);
    } catch (err) {
      log.warn?.(`delivery queue: signal handler failed: ${err.message}`);
    }
  };

  const probeState = (result) => ({
    running: !!result?.running,
    busy: !!result?.busy,
    dialog: !!result?.dialog,
  });

  const markDropped = (record, reason) => {
    record.state = 'dropped';
    record.droppedAt = iso(now());
    record.reason = reason;
    pushHistory(record);
  };

  /** When a target last saw a message delivered or dropped (ms since the epoch), 0 when never */
  const lastSeen = (key) => {
    const list = histories.get(key);
    const last = list?.[list.length - 1];
    const at = last
      ? Date.parse(last.deliveredAt ?? last.withdrawnAt ?? last.droppedAt ?? '')
      : NaN;
    return Number.isFinite(at) ? at : 0;
  };

  /**
   * Forgets the targets nobody waits for that saw no message for `historyMaxAgeMs`, with their
   * history: every pane or job ever messaged would stay in memory and in the store otherwise. A
   * target with a waiting message, a turn in flight or a submission under way is never forgotten.
   */
  const pruneStale = () => {
    const cutoff = now() - historyMaxAgeMs;
    let pruned = 0;
    for (const key of new Set([...targets.keys(), ...histories.keys()])) {
      const entry = targets.get(key);
      if (entry && (entry.held.length > 0 || entry.inFlight)) continue;
      if (pending.has(key) || lastSeen(key) > cutoff) continue;
      for (const record of histories.get(key) ?? []) records.delete(record.id);
      histories.delete(key);
      targets.delete(key);
      pruned += 1;
    }
    if (pruned > 0) persist();
  };

  const persist = () => {
    if (!file) return;
    const data = {
      version: STORE_VERSION,
      targets: Object.fromEntries(
        [...targets].map(([key, entry]) => [
          key,
          {
            target: entry.target,
            held: entry.held.map((r) => ({
              id: r.id,
              text: r.text,
              source: r.source,
              from: r.from,
              createdAt: r.createdAt,
              withdrawHash: r.withdrawHash,
              attempts: r.attempts,
            })),
            inFlight: entry.inFlight
              ? {
                  id: entry.inFlight.id,
                  at: entry.inFlight.at,
                  turns0: entry.inFlight.turns0,
                  sawBusy: entry.inFlight.sawBusy,
                }
              : null,
          },
        ])
      ),
      history: Object.fromEntries(
        [...histories].map(([key, list]) => [
          key,
          list.map((r) => ({
            id: r.id,
            text: r.text,
            source: r.source,
            from: r.from,
            createdAt: r.createdAt,
            deliveredAt: r.deliveredAt,
            droppedAt: r.droppedAt,
            withdrawnAt: r.withdrawnAt,
            by: r.by,
            reason: r.reason,
            receipt: r.receipt,
            attempts: r.attempts,
          })),
        ])
      ),
    };
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, file);
    } catch (err) {
      log.warn?.(`delivery queue: cannot write ${file}: ${err.message}`);
    }
  };

  const load = () => {
    if (!file) return;
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      log.warn?.(`delivery queue: no store at ${file}, starting empty`);
      return;
    }
    let data;
    try {
      data = JSON.parse(raw);
    } catch (err) {
      // A broken store must not stop the server: keep it aside for a look and start empty.
      const broken = `${file}.corrupt-${now()}`;
      try {
        fs.renameSync(file, broken);
      } catch {
        /* the broken file stays where it is */
      }
      log.warn?.(
        `delivery queue: store ${file} is unreadable (${err.message}), moved to ${broken}`
      );
      return;
    }
    if (!data || typeof data !== 'object') {
      log.warn?.(`delivery queue: store ${file} has an unexpected shape, starting empty`);
      return;
    }
    if (data.version !== undefined && data.version !== STORE_VERSION) {
      log.warn?.(
        `delivery queue: store ${file} has version ${data.version}, expected ${STORE_VERSION}, starting empty`
      );
      return;
    }
    for (const [key, stored] of Object.entries(data.targets || {})) {
      if (!stored || typeof stored !== 'object') continue;
      const entry = getTarget(key, stored.target || null);
      for (const held of stored.held || []) {
        if (!held || !held.id) continue;
        const record = {
          id: held.id,
          key,
          text: held.text ?? '',
          source: held.source ?? 'ui',
          from: held.from ?? null,
          createdAt: held.createdAt ?? iso(now()),
          state: 'held',
          withdrawHash: typeof held.withdrawHash === 'string' ? held.withdrawHash : null,
          attempts: typeof held.attempts === 'number' ? held.attempts : undefined,
        };
        entry.held.push(record);
        records.set(record.id, record);
      }
      const flight = stored.inFlight;
      if (flight && flight.id) {
        entry.inFlight = {
          id: flight.id,
          at: typeof flight.at === 'number' ? flight.at : now(),
          // The turn counter lives in the probe, which starts fresh after a restart: it counts the
          // turns of the current transcript from zero. A stored number can be above it (a /clear
          // wrote a new transcript), so the restored flight waits for the idle edge instead of a
          // counter that cannot grow.
          turns0: null,
          sawBusy: !!flight.sawBusy,
        };
      }
    }
    for (const [key, list] of Object.entries(data.history || {})) {
      if (!Array.isArray(list)) continue;
      const kept = list.slice(-historyMax);
      for (const item of kept) {
        if (!item || !item.id) continue;
        const record = {
          id: item.id,
          key,
          text:
            item.deliveredAt || item.withdrawnAt ? previewOf(item.text ?? '') : (item.text ?? ''),
          source: item.source ?? 'ui',
          from: item.from ?? null,
          createdAt: item.createdAt ?? iso(now()),
          state: item.deliveredAt ? 'delivered' : item.withdrawnAt ? 'withdrawn' : 'dropped',
          deliveredAt: item.deliveredAt,
          droppedAt: item.droppedAt,
          withdrawnAt: item.withdrawnAt,
          by: item.by,
          reason: item.reason,
          receipt: item.receipt,
          attempts: item.attempts,
        };
        records.set(record.id, record);
        histories.set(key, [...(histories.get(key) || []), record]);
      }
    }
    // an old store can hold targets nobody waits for and fat history texts: shrink it at once
    pruneStale();
  };

  const hasWork = () => {
    for (const entry of targets.values()) {
      if (entry.held.length > 0 || entry.inFlight) return true;
    }
    return false;
  };

  const schedulePump = () => {
    if (!started || timerSet || !hasWork()) return;
    timerSet = true;
    timer = setTimer(() => {
      timerSet = false;
      timer = null;
      void pump();
    }, pollMs);
    timer?.unref?.();
  };

  const stopPump = () => {
    if (!timerSet) return;
    timerSet = false;
    clearTimer(timer);
    timer = null;
  };

  /**
   * The reason the messages of a target wait: 'dialog' when it waits for an answer, else null.
   */
  const blockedOf = (probeResult) => (probeResult?.dialog ? 'dialog' : null);

  /**
   * A target is ready for a message when it runs no turn. An answer for a dialog is the
   * exception: it is meant for the dialog and goes in while the target waits for an answer -
   * a dialog means the turn waits for input, so the busy flag does not matter then (spec §4).
   */
  const readyFor = (probeResult, record) => {
    if (!probeResult || !probeResult.running) return false;
    if (record.source === 'answer') {
      if (probeResult.dialog) return true;
      return !probeResult.busy;
    }
    if (probeResult.busy) return false;
    return !probeResult.dialog;
  };

  /**
   * An answer that goes into a dialog: it is meant for that dialog, so it does not wait for the
   * messages that are already waiting and it does not end the turn the target is in (spec §4).
   */
  const answerForDialog = (result, record) => record.source === 'answer' && !!result?.dialog;

  /**
   * Types a message into the target. `false` from the delivery means "the target is not there"
   * (its terminal is not attached) — the same as a TargetNotConnectedError.
   */
  const deliverTo = async (target, text) => {
    const outcome = await deliver(target, text);
    if (outcome === false) throw new TargetNotConnectedError();
  };

  /**
   * Types a message and, where a receipt applies, waits for it in the target transcript. A text
   * that is not there may stand in the prompt without its Enter (05.12.): Enter alone sends it -
   * typing it again would put it in twice. Throws NotConfirmedError when it still is not there.
   */
  const deliverChecked = async (target, record) => {
    if (!confirm || !confirm.applies(target, record)) {
      await deliverTo(target, record.text);
      return;
    }
    // An earlier typing that arrived after its receipt gave up (a slow target) is delivered:
    // typing it again would put it in twice
    if (record.marked) {
      const late = await confirm.wait(target, record.marked, record.text, { ms: 0 });
      if (late === 'confirmed') {
        record.receipt = 'transcript';
        return;
      }
    }
    const marked = await confirm.mark(target).catch(() => null);
    // No transcript to look into: nothing could confirm the message, so it is not typed at all
    if (!marked) throw new NotConfirmedError('absent');
    record.marked = marked;
    await deliverTo(target, record.text);
    let outcome = await confirm.wait(target, marked, record.text);
    if (outcome === 'absent') {
      await confirm
        .resubmit(target)
        .catch((err) =>
          log.warn?.(`delivery queue: Enter for ${targetKey(target)} failed: ${err.message}`)
        );
      outcome = await confirm.wait(target, marked, record.text);
    }
    if (outcome !== 'confirmed') throw new NotConfirmedError(outcome);
    record.receipt = 'transcript';
  };

  /**
   * A typed message the target transcript does not show: it waits at the head of the queue and is
   * typed again after `retryMs` - up to `maxAttempts` times. A message that arrived cut off, or the
   * last attempt, is dropped and reported like a gone target (blockade), its whole text kept.
   * @returns {'waits'|'dropped'}
   */
  const unconfirmed = (entry, record, err) => {
    record.attempts = (record.attempts ?? 0) + 1;
    const index = entry.held.indexOf(record);
    if (err.outcome === 'partial' || record.attempts >= maxAttempts) {
      if (index >= 0) entry.held.splice(index, 1);
      const reason =
        err.outcome === 'partial'
          ? err.message
          : `not confirmed in the target transcript after ${record.attempts} attempts`;
      markDropped(record, reason);
      log.warn?.(`delivery queue: ${entry.key}: ${reason}`);
      onChange();
      persist();
      signalGone(entry, [record], reason, now());
      return 'dropped';
    }
    if (index < 0) entry.held.unshift(record);
    record.retryAt = now() + retryMs;
    log.warn?.(
      `delivery queue: ${entry.key}: ${err.message} (attempt ${record.attempts}/${maxAttempts}), typed again later`
    );
    onChange();
    persist();
    schedulePump();
    return 'waits';
  };

  const probeTarget = async (target) => {
    try {
      const result = await probe(target);
      return { ok: true, result };
    } catch (err) {
      // a broken probe is not a dead agent: keep the messages and try again later
      log.warn?.(`delivery queue: probe failed: ${err.message}`);
      return { ok: false, result: null };
    }
  };

  /**
   * Releases the next waiting message of one target: after a delivery the target is busy with the
   * turn that message started, so the next one waits until that turn ended.
   */
  const pumpTarget = async (entry) => {
    const { ok, result } = await probeTarget(entry.target);
    if (!ok) {
      // The state of the target cannot be read: its messages wait for it, but not forever (N3).
      if (entry.notReadableSince === null) entry.notReadableSince = now();
      else if (now() - entry.notReadableSince >= goneMs) dropUnreadable(entry);
      return;
    }
    entry.notReadableSince = null;
    entry.blocked = blockedOf(result);
    entry.lastProbe = probeState(result);

    if (!result.running) {
      if (entry.notRunningSince === null) entry.notRunningSince = now();
      else if (now() - entry.notRunningSince >= goneMs) {
        dropGone(entry);
      }
      return;
    }
    if (entry.notConnectedSince === null) {
      entry.notRunningSince = null;
    } else if (now() - entry.notConnectedSince >= goneMs) {
      // the terminal of the target stayed away: its messages wait no longer
      dropGone(entry);
      return;
    }

    if (entry.inFlight) {
      const flight = entry.inFlight;
      if (result.dialog) {
        // A dialog belongs to the turn: the turn is not over, so the message that waits for its
        // end stays. An answer for the dialog goes in below.
        entry.idlePolls = 0;
      } else if (result.busy) {
        // In memory only: the next write carries it, and a restart that misses it finds the
        // target busy again or falls back to the deadline (`at` is stored).
        flight.sawBusy = true;
        entry.idlePolls = 0;
      } else {
        entry.idlePolls += 1;
        // A harness that counts its turns is the proof that the turn ended; the idle edge alone
        // misses short turns between two polls (spec: "Turn-Signal"). Without a counter the edge
        // decides - two idle polls - and the deadline frees a target that starts no turn at all.
        const counter = flight.turns0 !== null && typeof result.turns === 'number';
        const grace = !flight.sawBusy && now() - flight.at >= startGraceMs;
        // A turn that was stopped with Esc writes no end marker, so the counter stays and the
        // flight would wait forever: after five idle polls (≈5 s) the edge frees it (review N1).
        const edge = flight.sawBusy && entry.idlePolls >= IDLE_EDGE_POLLS;
        const over = counter
          ? result.turns > flight.turns0 || grace || edge
          : (flight.sawBusy && entry.idlePolls >= 2) || grace;
        if (!over) return;
        // The poll that sees the turn end frees the turn only: the next poll (idle again)
        // delivers the next message, so it cannot slip into the turn that just ended.
        entry.inFlight = null;
        entry.idlePolls = 0;
        persist();
        return;
      }
    }

    while (entry.held.length > 0) {
      // A dialog takes the answers first: they are meant for it. The other messages keep their
      // place and wait for the dialog to end.
      const index = result.dialog ? entry.held.findIndex((r) => r.source === 'answer') : -1;
      const record = index >= 0 ? entry.held[index] : entry.held[0];
      if (!readyFor(result, record)) return;
      if (record.retryAt && now() < record.retryAt) return;
      try {
        await deliverChecked(entry.target, record);
      } catch (err) {
        if (err?.code === 'NOT_CONFIRMED') {
          if (unconfirmed(entry, record, err) === 'dropped') continue;
          return;
        }
        if (isTargetNotConnected(err)) {
          // The terminal of the target is not attached: the message stays and waits for it,
          // the same deadline as a target that runs nothing.
          if (entry.notConnectedSince === null) {
            entry.notConnectedSince = now();
            log.warn?.(`delivery queue: ${entry.key} is not connected: ${err.message}`);
          }
          persist();
          return;
        }
        entry.held.splice(index >= 0 ? index : 0, 1);
        markDropped(record, err.message);
        log.warn?.(`delivery queue: delivery to ${entry.key} failed: ${err.message}`);
        onChange();
        persist();
        continue; // the next message still gets its chance
      }
      entry.notConnectedSince = null;
      entry.held.splice(index >= 0 ? index : 0, 1);
      markDelivered(record);
      if (!entry.inFlight) {
        // The message starts a turn: the next one waits for its end. An answer that goes into a
        // dialog does not end the turn the target is in - it keeps it.
        entry.inFlight = {
          id: record.id,
          at: now(),
          turns0: typeof result.turns === 'number' ? result.turns : null,
          sawBusy: false,
        };
      }
      onChange();
      persist();
      return;
    }
  };

  /** Tells the blockade reporter that the messages of a target were dropped (no-op for none) */
  const signalGone = (entry, dropped, reason, since) => {
    if (dropped.length === 0) return;
    notify(onGone, {
      key: entry.key,
      target: entry.target,
      count: dropped.length,
      reason,
      since,
      from: dropped[0].from ?? null,
    });
  };

  const dropGone = (entry) => {
    const dropped = entry.held.splice(0, entry.held.length);
    const since = Math.min(
      ...[entry.notRunningSince, entry.notConnectedSince].filter((t) => t !== null),
      now()
    );
    entry.inFlight = null;
    // the next message gets a fresh deadline: the target may come back
    entry.notConnectedSince = null;
    entry.notRunningSince = null;
    for (const record of dropped) {
      markDropped(record, 'agent not running');
    }
    if (dropped.length > 0) {
      log.warn?.(
        `delivery queue: dropped ${dropped.length} message(s) of ${entry.key}: agent not running`
      );
      onChange();
    }
    persist();
    signalGone(entry, dropped, 'agent not running', since);
  };

  /**
   * The state of a target stayed unreadable: its messages wait no longer. The reason names the
   * cause - the state of the agent could not be read (review N3).
   */
  const dropUnreadable = (entry) => {
    const dropped = entry.held.splice(0, entry.held.length);
    const since = entry.notReadableSince ?? now();
    entry.inFlight = null;
    entry.notReadableSince = null;
    for (const record of dropped) {
      markDropped(record, 'agent state unreadable');
    }
    if (dropped.length > 0) {
      log.warn?.(
        `delivery queue: dropped ${dropped.length} message(s) of ${entry.key}: the agent state is unreadable`
      );
      onChange();
    }
    persist();
    signalGone(entry, dropped, 'agent state unreadable', since);
  };

  const pump = async () => {
    if (pumping || !started) return;
    pumping = true;
    try {
      // the rows are listed once for the whole round: the probe keeps them for its TTL
      for (const entry of [...targets.values()]) {
        if (!started) break;
        if (entry.held.length === 0 && !entry.inFlight) continue;
        // the same lock as submit: a message must not be delivered while another one is
        await withLock(entry.key, () => pumpTarget(entry));
      }
      // targets nobody waits for any more are forgotten once per round
      pruneStale();
    } finally {
      pumping = false;
      schedulePump();
    }
  };

  /** One target at a time: a second submission must not overtake the first one. */
  const withLock = (key, fn) => {
    const previous = chains.get(key) || Promise.resolve();
    pending.set(key, (pending.get(key) ?? 0) + 1);
    const run = previous.then(fn, fn);
    const tail = run
      .then(
        () => {},
        () => {}
      )
      .then(() => {
        // the last step of the key is done: the chain and the counter need no entry any more
        const left = (pending.get(key) ?? 1) - 1;
        if (left > 0) pending.set(key, left);
        else pending.delete(key);
        if (chains.get(key) === tail) chains.delete(key);
      });
    chains.set(key, tail);
    return run;
  };

  const submit = (target, text, { source = 'ui', from = null } = {}) => {
    const key = targetKey(target);
    return withLock(key, async () => {
      const entry = getTarget(key, target);
      // The capability to take this message back: 256 bits, only its hash is kept; the plain
      // token goes to the submitter in this one response
      const withdrawToken = crypto.randomBytes(32).toString('base64url');
      const record = {
        id: newId(),
        key,
        text,
        source,
        from,
        createdAt: iso(now()),
        state: 'held',
        withdrawHash: hashOf(withdrawToken),
      };
      records.set(record.id, record);
      const { ok, result } = await probeTarget(target);
      if (ok) {
        entry.blocked = blockedOf(result);
        entry.lastProbe = probeState(result);
      } else if (entry.notReadableSince === null) {
        // the state of the target cannot be read: the deadline for the unreadable state starts
        entry.notReadableSince = now();
      }
      if (ok && !result.running && entry.notRunningSince === null) {
        // the deadline for "the agent is gone" starts with the first sign of it
        entry.notRunningSince = now();
      }
      const canDeliver =
        ok &&
        readyFor(result, record) &&
        (answerForDialog(result, record) || (entry.held.length === 0 && !entry.inFlight));
      if (canDeliver) {
        try {
          await deliverChecked(target, record);
        } catch (err) {
          if (err?.code === 'NOT_CONFIRMED') {
            if (unconfirmed(entry, record, err) === 'dropped') {
              return { id: record.id, delivered: false, queued: false, reason: record.reason };
            }
            return {
              id: record.id,
              delivered: false,
              queued: true,
              unconfirmed: true,
              position: entry.held.indexOf(record) + 1,
              withdrawToken,
            };
          }
          if (isTargetNotConnected(err)) {
            // The terminal of the target is not attached: the message waits for it like a
            // target that runs nothing.
            if (entry.notConnectedSince === null) {
              entry.notConnectedSince = now();
              log.warn?.(`delivery queue: ${key} is not connected: ${err.message}`);
            }
            entry.held.push(record);
            records.set(record.id, record);
            persist();
            onChange();
            schedulePump();
            return {
              id: record.id,
              delivered: false,
              queued: true,
              position: entry.held.length,
              withdrawToken,
            };
          }
          markDropped(record, err.message);
          log.warn?.(`delivery queue: delivery to ${key} failed: ${err.message}`);
          onChange();
          persist();
          // the message is gone: the caller must see why
          return { id: record.id, delivered: false, queued: false, reason: err.message };
        }
        entry.notConnectedSince = null;
        markDelivered(record);
        if (!entry.inFlight) {
          // The message starts a turn: the next one waits for its end. An answer that goes into a
          // dialog does not end the turn the target is in - it keeps it.
          entry.inFlight = {
            id: record.id,
            at: now(),
            turns0: typeof result.turns === 'number' ? result.turns : null,
            sawBusy: false,
          };
        }
        onChange();
        persist();
        schedulePump();
        return { id: record.id, delivered: true, queued: false };
      }
      entry.held.push(record);
      records.set(record.id, record);
      persist();
      onChange();
      schedulePump();
      const response = {
        id: record.id,
        delivered: false,
        queued: true,
        position: entry.held.length,
        withdrawToken,
      };
      if (entry.blocked) response.blocked = entry.blocked;
      return response;
    });
  };

  const heldFor = (key) => {
    const entry = targets.get(key);
    if (!entry) return [];
    return entry.held.map((record, index) => ({
      id: record.id,
      text: record.text,
      source: record.source,
      from: record.from,
      createdAt: record.createdAt,
      position: index + 1,
    }));
  };

  const held = (key) => {
    const keys = key ? [key] : [...targets.keys()];
    return keys
      .map((k) => {
        const entry = targets.get(k);
        if (!entry) return null;
        const entries = heldFor(k);
        if (entries.length === 0) return null;
        const out = { key: k, target: entry.target, entries };
        if (entry.blocked) out.blocked = entry.blocked;
        return out;
      })
      .filter(Boolean);
  };

  const historyOf = (key) => {
    const list = histories.get(key) || [];
    return list.map((record) => ({
      id: record.id,
      key: record.key,
      text: record.text,
      source: record.source,
      from: record.from,
      createdAt: record.createdAt,
      deliveredAt: record.deliveredAt,
      droppedAt: record.droppedAt,
      withdrawnAt: record.withdrawnAt,
      by: record.by,
      reason: record.reason,
      receipt: record.receipt,
      attempts: record.attempts,
    }));
  };

  const historyAll = (key) => {
    if (key) return historyOf(key);
    const out = [];
    for (const k of histories.keys()) out.push(...historyOf(k));
    return out;
  };

  const status = (id) => {
    const record = records.get(id);
    if (!record) return { state: 'unknown' };
    if (record.state === 'held') {
      const entry = targets.get(record.key);
      const position = entry ? entry.held.findIndex((r) => r.id === id) : -1;
      if (position < 0) return { state: 'unknown' };
      const out = { state: 'held', position: position + 1 };
      if (entry.blocked) out.blocked = entry.blocked;
      if (record.attempts) out.attempts = record.attempts;
      return out;
    }
    if (record.state === 'delivered') {
      const out = { state: 'delivered', deliveredAt: record.deliveredAt };
      if (record.receipt) out.receipt = record.receipt;
      return out;
    }
    if (record.state === 'withdrawn') {
      return { state: 'withdrawn', withdrawnAt: record.withdrawnAt, by: record.by };
    }
    return { state: 'dropped', droppedAt: record.droppedAt, reason: record.reason };
  };

  /** One message with its whole text where the queue still has it (held or dropped), else null */
  const message = (id) => {
    const record = records.get(id);
    if (!record) return null;
    return {
      id: record.id,
      key: record.key,
      text: record.text,
      complete: record.state === 'held' || record.state === 'dropped',
      source: record.source,
      from: record.from,
      createdAt: record.createdAt,
      ...status(id),
    };
  };

  /**
   * Takes a message back while it is still held: its sender (`by` equals `from`) holding the
   * message's withdraw token (the one `submit` returned), or the owner in the UI (`by === 'ui'`). It runs in the chain of the target like submit and the pump, so
   * no pump round types it meanwhile. The record moves to the history as `withdrawn`; the
   * messages behind it move up. An empty target stays: the stale pruning removes it later.
   *
   * @param {string} id the id the queue gave the message
   * @param {{ by?: string|string[], token?: string }} [who] the verified caller: `'ui'`, or the ids
   *   the sender's session is known by (the caller of the route derives them, nothing here trusts a
   *   client) with the token the sender presents. A message without a stored token (stored before
   *   tokens existed) can only be withdrawn by `'ui'`.
   * @returns {Promise<{ ok: boolean, state: 'withdrawn'|'not-found'|'already-delivered'|'in-flight'|'forbidden' }>}
   */
  const withdraw = async (id, { by, token } = {}) => {
    const first = records.get(id);
    if (!first) return { ok: false, state: 'not-found' };
    const names = Array.isArray(by) ? by : [by];
    const owner = names.includes('ui');
    if (!owner && !(first.from && names.includes(first.from) && tokenMatches(first, token))) {
      return { ok: false, state: 'forbidden' };
    }
    return withLock(first.key, async () => {
      const record = records.get(id);
      if (!record) return { ok: false, state: 'not-found' };
      const entry = targets.get(record.key);
      const index = entry ? entry.held.findIndex((r) => r.id === id) : -1;
      if (record.state !== 'held' || index < 0) {
        if (entry?.inFlight?.id === id) return { ok: false, state: 'in-flight' };
        return { ok: false, state: 'already-delivered' };
      }
      entry.held.splice(index, 1);
      record.state = 'withdrawn';
      record.withdrawnAt = iso(now());
      record.by = owner ? 'ui' : first.from;
      pushHistory(record);
      onChange();
      persist();
      return { ok: true, state: 'withdrawn' };
    });
  };

  /**
   * The targets whose oldest waiting message is older than `olderThanMs` although the last probe
   * saw the target run no turn (idle) or wait in a dialog: a busy target is no blockade. `state`
   * names why the message waits: 'dialog', 'not-connected' (its terminal is not attached) or
   * 'idle'.
   */
  const stalled = (olderThanMs) => {
    const cutoff = now() - olderThanMs;
    const out = [];
    for (const entry of targets.values()) {
      const oldest = entry.held[0];
      const probe = entry.lastProbe;
      if (!oldest || !probe?.running || (probe.busy && !probe.dialog)) continue;
      if (!(Date.parse(oldest.createdAt) <= cutoff)) continue;
      out.push({
        key: entry.key,
        target: entry.target,
        count: entry.held.length,
        state: probe.dialog
          ? 'dialog'
          : entry.notConnectedSince !== null
            ? 'not-connected'
            : 'idle',
        oldest: {
          id: oldest.id,
          createdAt: oldest.createdAt,
          from: oldest.from,
          source: oldest.source,
        },
      });
    }
    return out;
  };

  /** Resumes the pumping of the persisted queues after a server restore. */
  const start = () => {
    started = true;
    schedulePump();
  };

  /** Stops the pump; the queues stay on disk and continue after the next start. */
  const stop = () => {
    started = false;
    stopPump();
  };

  load();

  return {
    submit,
    withdraw,
    held,
    heldFor,
    history: historyAll,
    status,
    message,
    stalled,
    start,
    stop,
  };
}
