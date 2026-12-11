#!/usr/bin/env node
// Fake orchestrator for the auto-threads e2e (synthetic data only): runs in the pane's PTY in place of
// `claude attach`, takes what Orkumo types (bracketed paste, then Enter) and writes it to its
// transcript as Claude Code would, with a short demo answer. Usage: fake-orchestrator.mjs <transcript.jsonl>
import crypto from 'crypto';
import fs from 'fs';

const file = process.argv[2];
const write = (o) => fs.appendFileSync(file, `${JSON.stringify(o)}\n`);
const entry = (type, content) => ({
  type,
  uuid: crypto.randomUUID(),
  timestamp: new Date().toISOString(),
  message: type === 'user' ? { role: 'user', content } : { id: `msg_${crypto.randomUUID().slice(0, 12)}`, role: 'assistant', content: [{ type: 'text', text: content }] },
});
process.stdout.write('Demo orchestrator (fixture). Messages typed here go to its transcript.\r\n> ');
if (process.stdin.isTTY) process.stdin.setRawMode(true);
let buf = '';
let paste = false;
let pending = '';
process.stdin.on('data', (d) => {
  pending += d.toString('utf8');
  for (;;) {
    if (pending.startsWith('\x1b[200~')) { paste = true; pending = pending.slice(6); continue; }
    if (pending.startsWith('\x1b[201~')) { paste = false; pending = pending.slice(6); continue; }
    if (pending.startsWith('\x1b')) {
      if (pending.length < 6 && '\x1b[200~'.startsWith(pending)) return; // wait for the rest
      pending = pending.slice(1);
      continue;
    }
    if (!pending) return;
    const ch = pending[0];
    pending = pending.slice(1);
    if (ch === '\x03') process.exit(0);
    if (ch === '\r' && !paste) {
      const text = buf.trim();
      buf = '';
      if (!text) continue;
      write(entry('user', text));
      process.stdout.write(`\r\n${text.replace(/\n/g, '\r\n')}\r\n`);
      setTimeout(() => {
        write(entry('assistant', `Noted (demo answer): ${text.split('\n').at(-1).slice(0, 60)}`));
        process.stdout.write('Noted.\r\n> ');
      }, 300);
      continue;
    }
    buf += ch;
  }
});
