/**
 * Delivery queue: one FIFO per agent target (a pane or a background job).
 *
 * A message is typed into the target only when the target runs no turn, has no message waiting
 * and no earlier delivery is still waiting for its turn to end. Otherwise it waits in the queue
 * until that turn ended, so the harness reads one message per turn instead of a block of text.
 *
 * The queue is persisted in `<data>/delivery-queue.json` (atomically, tmp + rename) so a server
 * restart continues the queues and keeps the turn the agent is in.
 *
 * A target that waits for an answer in a dialog is not typed into: the text would answer the
 * dialog instead of arriving as a message. Its waiting messages report `blocked: 'dialog'`. An
 * explicit answer (`source: 'answer'`) is the exception: it goes into the dialog as soon as the
 * queue of the target is empty. Every other message waits for the dialog to end - a report
 * (`source: 'report'`) must not answer a permission prompt.
 *
 * A target that cannot be typed into (its terminal is not attached after a server restart) is no
 * error: the message stays and waits for the target, like a target that runs nothing.
 *
 * `start()` resumes the pumping of the persisted queues after a server restore, `stop()` stops it
 * again; the queues stay on disk either way.
 */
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

const STORE_VERSION = 1;

export function createDeliveryQueue({
  file,
  probe,
  deliver,
  onChange = () => {},
  now = Date.now,
  pollMs = 1000,
  startGraceMs = 20000,
  goneMs = 60000,
  historyMax = 50,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  log = console,
}) {
  /**
   * key -> { key, target, held: record[], inFlight, notRunningSince, notConnectedSince, idlePolls, blocked }
   *
   * `idlePolls` counts the polls since the last busy one. It belongs to the target, not to the
   * in-flight message, so the in-flight message keeps the shape { id, at, turns0, sawBusy }.
   * `notConnectedSince` marks the moment the target could not be typed into (its terminal is not
   * attached); `blocked` names the reason its messages wait ('dialog').
   */
  const targets = new Map();
  /** key -> record[] (delivered/dropped), capped at historyMax */
  const histories = new Map();
  /** id -> record (held, delivered or dropped) */
  const records = new Map();
  /** key -> promise tail, serializes the submissions of one target */
  const chains = new Map();

  let timer = null;
  let timerSet = false;
  let started = false;
  let pumping = false;
  let seq = 0;

  const iso = (ts) => new Date(ts).toISOString();
  const newId = () =>
    `${now().toString(36)}-${(seq++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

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
        idlePolls: 0,
        blocked: null,
      };
      targets.set(key, entry);
    } else if (target) {
      entry.target = target;
    }
    return entry;
  };

  const pushHistory = (record) => {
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
  };

  const markDropped = (record, reason) => {
    record.state = 'dropped';
    record.droppedAt = iso(now());
    record.reason = reason;
    pushHistory(record);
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
            reason: r.reason,
          })),
        ])
      ),
    };
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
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
        };
        entry.held.push(record);
        records.set(record.id, record);
      }
      const flight = stored.inFlight;
      if (flight && flight.id) {
        entry.inFlight = {
          id: flight.id,
          at: typeof flight.at === 'number' ? flight.at : now(),
          turns0: typeof flight.turns0 === 'number' ? flight.turns0 : null,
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
          text: item.text ?? '',
          source: item.source ?? 'ui',
          from: item.from ?? null,
          createdAt: item.createdAt ?? iso(now()),
          state: item.deliveredAt ? 'delivered' : 'dropped',
          deliveredAt: item.deliveredAt,
          droppedAt: item.droppedAt,
          reason: item.reason,
        };
        records.set(record.id, record);
        histories.set(key, [...(histories.get(key) || []), record]);
      }
    }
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
   * exception: it is meant for the dialog and goes in while the target waits for an answer.
   */
  const readyFor = (probeResult, record) => {
    if (!probeResult || !probeResult.running || probeResult.busy) return false;
    if (record.source === 'answer') return true;
    return !probeResult.dialog;
  };

  /**
   * Types a message into the target. `false` from the delivery means "the target is not there"
   * (its terminal is not attached) — the same as a TargetNotConnectedError.
   */
  const deliverTo = async (target, text) => {
    const outcome = await deliver(target, text);
    if (outcome === false) throw new TargetNotConnectedError();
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
    if (!ok) return;
    entry.blocked = blockedOf(result);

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
      if (result.busy) {
        if (!flight.sawBusy) {
          flight.sawBusy = true;
          persist();
        }
        entry.idlePolls = 0;
      } else {
        entry.idlePolls += 1;
        const over =
          (flight.turns0 !== null &&
            typeof result.turns === 'number' &&
            result.turns > flight.turns0) ||
          (flight.sawBusy && entry.idlePolls >= 2) ||
          (!flight.sawBusy && now() - flight.at >= startGraceMs);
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
      const record = entry.held[0];
      if (!readyFor(result, record)) return;
      try {
        await deliverTo(entry.target, record.text);
      } catch (err) {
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
        entry.held.shift();
        markDropped(record, err.message);
        log.warn?.(`delivery queue: delivery to ${entry.key} failed: ${err.message}`);
        onChange();
        persist();
        continue; // the next message still gets its chance
      }
      entry.notConnectedSince = null;
      entry.held.shift();
      markDelivered(record);
      entry.inFlight = {
        id: record.id,
        at: now(),
        turns0: typeof result.turns === 'number' ? result.turns : null,
        sawBusy: false,
      };
      onChange();
      persist();
      return;
    }
  };

  const dropGone = (entry) => {
    const dropped = entry.held.splice(0, entry.held.length);
    entry.inFlight = null;
    // the next message gets a fresh deadline: the target may come back
    entry.notConnectedSince = null;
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
  };

  const pump = async () => {
    if (pumping || !started) return;
    pumping = true;
    try {
      for (const entry of [...targets.values()]) {
        if (!started) break;
        if (entry.held.length === 0 && !entry.inFlight) continue;
        // the same lock as submit: a message must not be delivered while another one is
        await withLock(entry.key, () => pumpTarget(entry));
      }
    } finally {
      pumping = false;
      schedulePump();
    }
  };

  /** One target at a time: a second submission must not overtake the first one. */
  const withLock = (key, fn) => {
    const previous = chains.get(key) || Promise.resolve();
    const run = previous.then(fn, fn);
    chains.set(
      key,
      run.then(
        () => {},
        () => {}
      )
    );
    return run;
  };

  const submit = (target, text, { source = 'ui', from = null } = {}) => {
    const key = targetKey(target);
    return withLock(key, async () => {
      const entry = getTarget(key, target);
      const record = {
        id: newId(),
        key,
        text,
        source,
        from,
        createdAt: iso(now()),
        state: 'held',
      };
      records.set(record.id, record);
      const { ok, result } = await probeTarget(target);
      if (ok) entry.blocked = blockedOf(result);
      if (ok && !result.running && entry.notRunningSince === null) {
        // the deadline for "the agent is gone" starts with the first sign of it
        entry.notRunningSince = now();
      }
      const canDeliver =
        ok && readyFor(result, record) && entry.held.length === 0 && !entry.inFlight;
      if (canDeliver) {
        try {
          await deliverTo(target, text);
        } catch (err) {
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
            return { id: record.id, delivered: false, queued: true, position: entry.held.length };
          }
          markDropped(record, err.message);
          log.warn?.(`delivery queue: delivery to ${key} failed: ${err.message}`);
          onChange();
          persist();
          return { id: record.id, delivered: false, queued: false };
        }
        entry.notConnectedSince = null;
        markDelivered(record);
        entry.inFlight = {
          id: record.id,
          at: now(),
          turns0: typeof result.turns === 'number' ? result.turns : null,
          sawBusy: false,
        };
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
      reason: record.reason,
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
      return out;
    }
    if (record.state === 'delivered') {
      return { state: 'delivered', deliveredAt: record.deliveredAt };
    }
    return { state: 'dropped', droppedAt: record.droppedAt, reason: record.reason };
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

  return { submit, held, heldFor, history: historyAll, status, start, stop };
}
