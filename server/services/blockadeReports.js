/**
 * Blockade reports: Orkumo tells the configured recipients (settings `agentView.blockadeReports`
 * `targets`, e.g. the orchestrator proxy) about a blockade itself, once per incident, instead of
 * relying on every agent to report it.
 *
 * An incident has a key (`start-gate`, `unreachable:<pane:id|job:id|agent:id>`,
 * `queue:<target>:<message id>`, `approval|decision:<orchestrator>:<entry>`). An open key is a
 * duplicate: the mechanism, a worker and an orchestrator (`orkumo blockade <key> <text>`) report
 * the same incident once. A resolved key that comes back is a new incident. The text is one line
 * of at most 300 characters: cause, since when, options.
 *
 * A report goes through the delivery queue (`source: 'report'`, never into a dialog). A recipient
 * counts as told once the queue took the message; a recipient that cannot be found keeps the
 * incident pending and `flush()` (the 60 s tick) sends it later. The incidents live in
 * `<data>/blockades.json`, so a restart does not report them again.
 */
import fs from 'fs';
import path from 'path';
import { targetKey } from './deliveryQueue.js';

export const BLOCKADE_TEXT_MAX = 300;
export const BLOCKADE_DEFAULTS = Object.freeze({ targets: [], queueMinutes: 15, approvalHours: 4 });

const STORE_VERSION = 1;
const HOUR = 60 * 60_000;
/** An incident not seen (or resolved) for this long is forgotten */
const FORGET_AFTER_MS = 7 * 24 * HOUR;
const KEY_SHOWN_MAX = 80;

/** The blockade settings with their defaults; `targets` empty = off */
export function blockadeConfig(settings) {
  const stored = settings?.blockadeReports ?? {};
  return {
    targets: Array.isArray(stored.targets) ? stored.targets : [],
    queueMinutes: stored.queueMinutes ?? BLOCKADE_DEFAULTS.queueMinutes,
    approvalHours: stored.approvalHours ?? BLOCKADE_DEFAULTS.approvalHours,
  };
}

const minuteIso = (ms) => `${new Date(ms).toISOString().slice(0, 16)}Z`;
const cut = (text, max) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);
/** One line: line breaks and control characters become spaces */
const oneLine = (text) =>
  String(text ?? '')
    // eslint-disable-next-line no-control-regex -- control characters are what this removes
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .trim();

/**
 * The report line: `Orkumo blockade [<key>]: <cause>. Since <time>. Options: <a>; <b>.` The cause
 * is shortened to fit, never the limit.
 */
export function blockadeText({ key, cause, since, options = [] }) {
  const head = `Orkumo blockade [${cut(oneLine(key), KEY_SHOWN_MAX)}]: `;
  const tail = `. Since ${minuteIso(since)}. Options: ${options.map(oneLine).join('; ')}.`;
  const room = BLOCKADE_TEXT_MAX - head.length - tail.length;
  const text = `${head}${cut(oneLine(cause), Math.max(room, 1))}${tail}`;
  return cut(text, BLOCKADE_TEXT_MAX);
}

/** The start gate refused a start (startGate.js `{ code, out }`) */
export function startGateIncident({ code, out }, { at, requester } = {}) {
  return {
    key: 'start-gate',
    cause: `start ${requester ? `asked by ${requester} ` : ''}refused by the start gate, exit ${code ?? 'none'}: ${out || 'no reason given'}`,
    since: at,
    options: [
      'wait until the gate passes (quota reset)',
      'start it from the Orkumo app',
      'change agentView.startGate',
    ],
  };
}

/** Messages to a target (queue key `pane:<id>` / `job:<id>`) could not reach it */
export function unreachableIncident({ key, reason, count = 1, from, since }) {
  return {
    key: `unreachable:${key}`,
    cause: `${count} message(s)${from ? ` from ${from}` : ''} to ${key} not delivered: ${reason}`,
    since,
    options: ['restart or respawn the agent', 'send it to a running agent (orkumo agents)'],
  };
}

const WAIT_REASON = {
  dialog: 'the agent waits in a dialog',
  'not-connected': 'its terminal is not attached',
  idle: 'the agent runs no turn',
};

/**
 * Messages that wait in the queue although their target is idle (deliveryQueue `stalled`): one
 * incident per oldest waiting message. Targets of the reports themselves are left out: a report
 * about them would wait in the same queue.
 */
export function queueIncidents(stalled, { now, isTarget = () => false }) {
  return stalled
    .filter((s) => !isTarget(s.key))
    .map((s) => {
      const since = Date.parse(s.oldest.createdAt);
      const minutes = Math.floor((now - since) / 60_000);
      return {
        key: `queue:${s.key}:${s.oldest.id}`,
        cause: `${s.count} message(s) wait ${minutes} min for ${s.key}${s.oldest.from ? ` (oldest from ${s.oldest.from})` : ''}; ${WAIT_REASON[s.state] ?? WAIT_REASON.idle}`,
        since,
        options:
          s.state === 'dialog'
            ? ['answer the dialog in the pane', 'orkumo send --answer <id> <answer>']
            : ['open the pane and check the agent', 'orkumo queue <id>'],
      };
    });
}

/**
 * Unanswered approvals and decisions of the shown status reports older than `approvalHours`.
 * @param {Array<{ report: object, answers?: object }>} states report store states
 */
export function approvalIncidents(states, { approvalHours, now }) {
  const out = [];
  for (const state of states) {
    const orchestrator = state.report?.orchestrator ?? {};
    for (const entry of state.report?.inbox ?? []) {
      if (entry.kind !== 'approval' && entry.kind !== 'decision') continue;
      if (state.answers?.[entry.id]) continue;
      const since = Date.parse(entry.createdAt);
      if (!Number.isFinite(since) || now - since < approvalHours * HOUR) continue;
      const recommended = entry.options?.find((o) => o.id === entry.recommendation)?.label;
      out.push({
        key: `${entry.kind}:${orchestrator.id}:${entry.id}`,
        cause: `${entry.kind} "${entry.title}" of ${orchestrator.name || orchestrator.id} unanswered for ${Math.floor((now - since) / HOUR)} h`,
        since,
        options: [
          recommended ? `take the recommendation: ${recommended}` : 'approve it',
          'answer in the Status view',
        ],
      });
    }
  }
  return out;
}

/**
 * @param {object} deps
 * @param {string} [deps.file] the store
 * @param {() => { targets: string[] }} deps.getConfig blockadeConfig of the current settings
 * @param {(ref: string) => Promise<object|null>} deps.resolveTarget the queue target of a recipient
 * @param {(target: object, text: string, options: object) => Promise<object>} deps.submit deliveryQueue.submit
 */
export function createBlockadeReporter({
  file,
  getConfig,
  resolveTarget,
  submit,
  now = Date.now,
  log = console,
}) {
  /** key -> { key, text, since, firstAt, seenAt, resolvedAt, sentTo: { ref: { id, at } } } */
  const incidents = new Map();
  /** key -> the running send of that incident */
  const sending = new Map();
  /** queue keys of the recipients seen so far */
  const targetKeys = new Set();

  const persist = () => {
    if (!file) return;
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(
        tmp,
        JSON.stringify({ version: STORE_VERSION, incidents: Object.fromEntries(incidents) })
      );
      fs.renameSync(tmp, file);
    } catch (err) {
      log.warn?.(`blockade reports: cannot write ${file}: ${err.message}`);
    }
  };

  const load = () => {
    if (!file || !fs.existsSync(file)) return;
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data?.version !== STORE_VERSION) throw new Error(`version ${data?.version}`);
      for (const [key, incident] of Object.entries(data.incidents ?? {})) {
        if (incident && typeof incident.text === 'string')
          incidents.set(key, { ...incident, key, sentTo: incident.sentTo ?? {} });
      }
    } catch (err) {
      log.warn?.(`blockade reports: store ${file} unreadable (${err.message}), starting empty`);
    }
  };

  const isOpen = (incident) => !!incident && !incident.resolvedAt;

  const prune = () => {
    const t = now();
    let pruned = false;
    for (const [key, incident] of incidents) {
      const last = incident.resolvedAt ?? incident.seenAt;
      if (t - last > FORGET_AFTER_MS && !sending.has(key)) {
        incidents.delete(key);
        pruned = true;
      }
    }
    if (pruned) persist();
  };

  const resolveQuietly = async (ref) => {
    try {
      const target = await resolveTarget(ref);
      if (target) targetKeys.add(targetKey(target));
      return target;
    } catch (err) {
      log.warn?.(`blockade reports: cannot find recipient ${ref}: ${err.message}`);
      return null;
    }
  };

  /** Sends an open incident to the recipients that do not have it yet; one send per incident */
  const sendMissing = (incident) => {
    const running = sending.get(incident.key);
    if (running) return running;
    const run = (async () => {
      let changed = false;
      for (const ref of getConfig().targets) {
        if (incident.sentTo[ref] || !isOpen(incident)) continue;
        const target = await resolveQuietly(ref);
        if (!target) continue;
        try {
          const result = await submit(target, incident.text, {
            source: 'report',
            from: 'orkumo-blockade',
          });
          if (result?.delivered || result?.queued) {
            incident.sentTo[ref] = { id: result.id ?? null, at: now() };
            changed = true;
          } else {
            log.warn?.(
              `blockade reports: ${ref} refused ${incident.key}: ${result?.reason ?? '?'}`
            );
          }
        } catch (err) {
          log.warn?.(`blockade reports: sending ${incident.key} to ${ref} failed: ${err.message}`);
        }
      }
      if (changed) persist();
    })().finally(() => sending.delete(incident.key));
    sending.set(incident.key, run);
    return run;
  };

  const view = (incident, targets = getConfig().targets) => ({
    key: incident.key,
    text: incident.text,
    since: new Date(incident.since).toISOString(),
    firstAt: new Date(incident.firstAt).toISOString(),
    resolvedAt: incident.resolvedAt ? new Date(incident.resolvedAt).toISOString() : null,
    sentTo: Object.keys(incident.sentTo),
    pending: isOpen(incident) ? targets.filter((ref) => !incident.sentTo[ref]) : [],
  });

  /**
   * Reports an incident ({ key, cause, since, options } or { key, text }) unless its key is open.
   * @returns {Promise<{ key, duplicate: boolean, off?: true, sent: string[], pending: string[] }>}
   */
  const report = async (input) => {
    const { targets } = getConfig();
    if (targets.length === 0)
      return { key: input.key, off: true, duplicate: false, sent: [], pending: [] };
    prune();
    const t = now();
    const existing = incidents.get(input.key);
    if (isOpen(existing)) {
      // still there: keep it from being forgotten (written at most once an hour)
      if (t - existing.seenAt >= HOUR) {
        existing.seenAt = t;
        persist();
      }
      await sendMissing(existing);
      const shown = view(existing, targets);
      return { key: input.key, duplicate: true, sent: shown.sentTo, pending: shown.pending };
    }
    const since = Number.isFinite(input.since) ? input.since : t;
    const incident = {
      key: input.key,
      text: input.text
        ? cut(oneLine(input.text), BLOCKADE_TEXT_MAX)
        : blockadeText({ ...input, since }),
      since,
      firstAt: t,
      seenAt: t,
      resolvedAt: null,
      sentTo: {},
    };
    incidents.set(input.key, incident);
    persist();
    await sendMissing(incident);
    const shown = view(incident, targets);
    return { key: input.key, duplicate: false, sent: shown.sentTo, pending: shown.pending };
  };

  /** The blockade is over: the next one with this key is a new incident */
  const resolve = (key) => {
    const incident = incidents.get(key);
    if (!isOpen(incident)) return false;
    incident.resolvedAt = now();
    persist();
    return true;
  };

  /** The tick: forgets old incidents, learns the recipients' queue keys, sends what is pending */
  const flush = async () => {
    prune();
    const { targets } = getConfig();
    for (const ref of targets) await resolveQuietly(ref);
    for (const incident of [...incidents.values()]) {
      if (isOpen(incident) && targets.some((ref) => !incident.sentTo[ref]))
        await sendMissing(incident);
    }
  };

  load();

  return {
    report,
    resolve,
    flush,
    list: () => [...incidents.values()].map((incident) => view(incident)),
    isTarget: (key) => targetKeys.has(key),
  };
}
