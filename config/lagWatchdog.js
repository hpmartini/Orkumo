/**
 * Watches an event loop for stalls. Shared by the Electron main process and the server.
 *
 * A blocked loop cannot report itself, so a worker thread (`lagWatchdogWorker.js`) reads a heartbeat
 * this loop writes into shared memory and pulls the stack of the running code while it is blocked.
 *
 * Lines go to `<dataDir>/watchdog.log` as JSON. A stall over HANG_MS also runs the `alertCommand` of
 * `<dataDir>/watchdog.json` (argument array, message on stdin), if there is one.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';

/** Stalls from here on are logged with their stack */
export const LAG_MS = 1000;
/** Stalls from here on also raise an alert */
export const HANG_MS = 5000;
export const BEAT_MS = 100;
/** How long a line waits for its stack; a native call yields none before it returns, maybe never */
const STACK_WAIT_MS = 1000;
export const SUMMARY_MS = 5 * 60_000;
/** A start from the Finder leaves only the system PATH, whose python3 or node may be too old or missing */
const ALERT_PATH_PREFIX = '/opt/homebrew/bin:/usr/local/bin';
const ALERT_PAUSE_MS = 10 * 60_000;
const MAX_LOG_BYTES = 5 * 1024 * 1024;

export function startLagWatchdog({ name, dataDir }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const beat = new Int32Array(new SharedArrayBuffer(4));
  const timer = setInterval(() => Atomics.add(beat, 0, 1), BEAT_MS);
  timer.unref();
  const worker = new Worker(new URL('./lagWatchdogWorker.js', import.meta.url), {
    workerData: { name, dataDir, beat },
    execArgv: [], // flags of the watched process (--input-type, loaders) can keep a worker from starting
  });
  worker.unref();
  // The watchdog must never take the process it watches down with it
  worker.on('error', (err) => console.error(`[watchdog] ${name} stopped:`, err.message));
  return () => {
    clearInterval(timer);
    return worker.terminate();
  };
}

/** Appends one JSON line; the log keeps one older generation */
export function writeLag(dataDir, entry) {
  const file = path.join(dataDir, 'watchdog.log');
  try {
    if (fs.statSync(file, { throwIfNoEntry: false })?.size > MAX_LOG_BYTES) {
      fs.renameSync(file, `${file}.1`);
    }
    fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
  } catch (err) {
    console.error('[watchdog] log failed:', err.message);
  }
}

const alertCommand = (dataDir) => {
  try {
    const { alertCommand: cmd } = JSON.parse(
      fs.readFileSync(path.join(dataDir, 'watchdog.json'), 'utf8')
    );
    return Array.isArray(cmd) && cmd.length > 0 && cmd.every((a) => typeof a === 'string')
      ? cmd
      : null;
  } catch {
    return null; // no alert set up
  }
};

/** Returns `alert(text)`: runs the alert command at most once per ALERT_PAUSE_MS and logs its outcome */
export function createAlert({ name, dataDir }) {
  let lastAt = -Infinity;
  return (text) => {
    const cmd = alertCommand(dataDir);
    if (!cmd || performance.now() - lastAt < ALERT_PAUSE_MS) return;
    lastAt = performance.now();
    const proc = spawn(cmd[0], cmd.slice(1), {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PATH: `${ALERT_PATH_PREFIX}:${process.env.PATH ?? ''}` },
    });
    let output = '';
    const collect = (data) => (output = (output + data).slice(-500));
    proc.stdout.on('data', collect);
    proc.stderr.on('data', collect);
    proc.on('error', (err) => writeLag(dataDir, { name, event: 'alert', error: err.message }));
    proc.on('close', (code) =>
      writeLag(dataDir, { name, event: 'alert', code, output: output.trim() })
    );
    proc.stdin.on('error', () => {}); // a command that does not read its stdin
    proc.stdin.end(text);
  };
}

/**
 * Turns heartbeat ages into log lines: `lag` once a stall passes LAG_MS, `hang` (plus alert) once it
 * passes HANG_MS, `stack` if that arrived only after its line, `recovered` with the full duration, and a `summary` every SUMMARY_MS.
 * `sample()` resolves to the stack of the blocked code, or null.
 */
export function createStallTracker({
  name,
  dataDir,
  sample,
  alert = createAlert({ name, dataDir }),
}) {
  let stall = null;
  let maxMs = 0;
  let summaryAt = performance.now();

  const report = async (event, ms) => {
    const current = stall;
    let late = false;
    const sampled = sample()
      .catch(() => null) // the frame went away: the stall is still worth its line
      .then((stack) => {
        if (!stack || stack === current.stack) return;
        current.stack = stack;
        if (late) writeLag(dataDir, { name, event: 'stack', stack });
      });
    await Promise.race([sampled, setTimeout(STACK_WAIT_MS).then(() => (late = true))]);
    writeLag(dataDir, { name, event, ms: Math.round(ms), stack: current.stack });
    if (event === 'hang') {
      alert(
        `Orkumo ${name}: event loop blocked for more than ${HANG_MS / 1000} s\n` +
          `${current.stack ?? 'no stack'}\nLog: ${path.join(dataDir, 'watchdog.log')}\n`
      );
    }
  };

  return {
    /** The loop has not answered for `ms` */
    late(ms) {
      maxMs = Math.max(maxMs, ms);
      if (ms < LAG_MS) return;
      if (!stall) {
        stall = {};
        void report('lag', ms);
      }
      if (ms >= HANG_MS && !stall.hang) {
        stall.hang = true;
        void report('hang', ms);
      }
    },
    /** The loop answered after `ms` */
    answered(ms) {
      maxMs = Math.max(maxMs, ms);
      if (stall) writeLag(dataDir, { name, event: 'recovered', ms: Math.round(ms) });
      stall = null;
      if (performance.now() - summaryAt < SUMMARY_MS) return;
      writeLag(dataDir, { name, event: 'summary', maxMs: Math.round(maxMs) });
      maxMs = 0;
      summaryAt = performance.now();
    },
    /** The watcher itself was held up (machine asleep): the age says nothing about the loop */
    discard() {
      if (stall) writeLag(dataDir, { name, event: 'discarded' });
      stall = null;
    },
  };
}
