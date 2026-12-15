/** Worker thread of `lagWatchdog.js`: watches the heartbeat of the thread that started it */
import { Session } from 'node:inspector';
import { performance } from 'node:perf_hooks';
import { workerData } from 'node:worker_threads';
import { BEAT_MS, LAG_MS, createStallTracker } from './lagWatchdog.js';

const { name, dataDir, beat } = workerData;
const MAX_FRAMES = 12;
/** A native call (execFileSync) only yields its stack once it returns */
const SAMPLE_TIMEOUT_MS = 60_000;

const frame = ({ functionName, location }, urls) =>
  `${functionName || '(anonymous)'} ${(urls.get(location.scriptId) ?? '').split('/').pop()}:${location.lineNumber + 1}:${(location.columnNumber ?? 0) + 1}`;

/**
 * Stack of what the watched thread runs right now. The inspector session stays inside the process
 * (no port) and exists only during a stall, so an idle watchdog costs the loop nothing.
 */
function sampleStack() {
  return new Promise((resolve) => {
    const session = new Session();
    const seen = Atomics.load(beat, 0);
    const urls = new Map(); // call frames come without the url of their script
    const finish = (stack) => {
      clearTimeout(timer);
      session.disconnect(); // also resumes a paused thread
      resolve(stack);
    };
    const timer = setTimeout(finish, SAMPLE_TIMEOUT_MS, null);
    session.connectToMainThread();
    session.on('Debugger.scriptParsed', ({ params }) => urls.set(params.scriptId, params.url));
    session.on('Debugger.paused', ({ params }) => {
      // a beat since the request: the stall is over, these frames are someone else's
      const stale = Atomics.load(beat, 0) !== seen;
      finish(
        stale
          ? null
          : params.callFrames
              .slice(0, MAX_FRAMES)
              .map((f) => frame(f, urls))
              .join(' < ')
      );
    });
    session.post('Debugger.enable');
    session.post('Debugger.pause');
  });
}

const tracker = createStallTracker({ name, dataDir, sample: sampleStack });
let count = Atomics.load(beat, 0);
let beatAt = performance.now();
let checkedAt = beatAt;

setInterval(() => {
  const now = performance.now();
  const asleep = now - checkedAt > LAG_MS;
  checkedAt = now;
  const current = Atomics.load(beat, 0);
  if (asleep) tracker.discard();
  else if (current !== count) tracker.answered(now - beatAt);
  else tracker.late(now - beatAt);
  if (asleep || current !== count) beatAt = now;
  count = current;
}, BEAT_MS);
