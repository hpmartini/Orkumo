#!/usr/bin/env node
// Stub of the `claude` binary at the process boundary (tests only): `agents --json` lists the
// sessions of STUB_SESSIONS (a JSON file). A `-p` call answers as a confident topic model would
// (the removed thread-topic classifier, #404) and is logged to STUB_LOG: a server that still asks
// a model to sort messages shows in the log and opens a thread.
import fs from 'fs';

const args = process.argv.slice(2);
if (!args.includes('-p')) {
  process.stdout.write(
    process.env.STUB_SESSIONS ? fs.readFileSync(process.env.STUB_SESSIONS, 'utf8') : '[]'
  );
  process.exit(0);
}
process.env.STUB_LOG && fs.appendFileSync(process.env.STUB_LOG, `${JSON.stringify(args)}\n`);
process.stdin.resume();
process.stdin.on('end', () =>
  console.log(JSON.stringify({ topic: 'new', slug: 'newsletter', name: 'Newsletter', confidence: 0.97 }))
);
