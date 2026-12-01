/**
 * A fake agent for the delivery integration test: it stands in for a Claude pane.
 *
 * It reads the messages that are pasted into its terminal (bracketed paste + Enter), writes them
 * into a Claude-shaped transcript and takes its time per turn. A message that arrives while the
 * turn runs is absorbed into it (like a real harness), so the transcript shows two user records
 * in one turn when a message was typed too early.
 *
 * Usage: node fakeAgent.mjs <transcript> <status>
 *   transcript - the JSONL the delivery probe counts the finished turns of
 *   status     - the file the agent writes 'busy' / 'idle' into; the agent row reports it
 *
 * Env: FAKE_AGENT_TURN_MS (how long a turn takes, default 1500), FAKE_AGENT_BUSY_MS (the agent
 * is busy right after the start, as if it still worked on a turn).
 */
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

const [transcriptPath, statusPath] = process.argv.slice(2);
const TURN_MS = Number(process.env.FAKE_AGENT_TURN_MS || 1500);
const BUSY_MS = Number(process.env.FAKE_AGENT_BUSY_MS || 0);

const append = (record) => fs.appendFileSync(transcriptPath, `${JSON.stringify(record)}\n`);
const setStatus = (state) => fs.writeFileSync(statusPath, state);

/** The markers of a bracketed paste, built from their code point (a literal ESC is a control char) */
const ESC = String.fromCharCode(27);
const PASTE_START = new RegExp(`${ESC}\\[200~`, 'g');
const PASTE_END = new RegExp(`${ESC}\\[201~`, 'g');

let busy = false;

/** A turn: the message is recorded, the agent works, then the turn ends. */
function turn(text) {
  append({
    parentUuid: null,
    isSidechain: false,
    userType: 'external',
    cwd: process.cwd(),
    sessionId: 'fake-agent',
    version: '1.0.0',
    type: 'user',
    message: { role: 'user', content: text },
    uuid: randomUUID(),
    timestamp: new Date().toISOString(),
  });
  // a message that arrives during the turn belongs to that turn
  if (busy) return;
  busy = true;
  setStatus('busy');
  const output = setInterval(() => process.stdout.write('.'), 400);
  setTimeout(() => {
    clearInterval(output);
    append({
      type: 'system',
      subtype: 'turn_duration',
      durationMs: TURN_MS,
      sessionId: 'fake-agent',
      timestamp: new Date().toISOString(),
    });
    busy = false;
    setStatus('idle');
  }, TURN_MS);
}

setStatus('idle');
if (BUSY_MS > 0) {
  // the agent still works on something: the messages that arrive now wait for its turn
  setStatus('busy');
  setTimeout(() => setStatus('idle'), BUSY_MS);
}

// an agent that dies is not busy any more
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(signal, () => {
    setStatus('idle');
    process.exit(0);
  });
}

// the paste arrives as ESC[200~ … ESC[201~, the Enter as a line end
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.search(/[\r\n]/)) !== -1) {
    const line = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    const text = line.replace(PASTE_START, '').replace(PASTE_END, '').trim();
    if (text) turn(text);
  }
});
