#!/usr/bin/env node
/**
 * AC-2 regression (docs/konzept-nachrichtenzustellung.md): a message `orkumo send` reports as
 * delivered to a Claude background job must stand in that job's transcript.
 *
 * Sends messages through the real send API (`POST /api/agents/:id/reply`, the route `orkumo send`
 * uses for a background job) of a running Orkumo server to a real test job, then reads the job's
 * transcript. Red: the API says `delivered` but the transcript lacks the text.
 *
 *   node scripts/review/zustellung-ac2.mjs --api http://127.0.0.1:3391/api --job <jobId> \
 *     [--sizes 1500,300,4000] [--lines 5] [--parallel 1]
 *
 * --parallel 1 sends all messages at once (the target is busy with the first while the others
 * come in: fault injection "target busy").
 *
 * Use a throwaway job (`claude --bg --model haiku …`): the messages land in its context.
 * Exit 0 = every message honest: reported delivered and in the transcript exactly once as a whole
 * prompt of its own, or not delivered and reported so. 1 = at least one message lost, cut, merged
 * into another prompt or doubled.
 */
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .join(' ')
    .split(/\s*--/)
    .filter(Boolean)
    .map((part) => {
      const [key, ...rest] = part.split(' ');
      return [key, rest.join(' ')];
    })
);
const api = args.api || 'http://127.0.0.1:3391/api';
const job = args.job;
if (!job) {
  console.error('usage: --api <url> --job <jobId> [--sizes 1500,300] [--lines 5]');
  process.exit(2);
}
const sizes = (args.sizes || '1500').split(',').map(Number);
const lines = Number(args.lines || 5);
const settleMs = Number(args.settle || 20000);
const parallel = args.parallel === '1';

/** POST without the 300 s header timeout of fetch: a busy target can hold the request long */
const post = (url, body) =>
  new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          let json = {};
          try {
            json = JSON.parse(raw);
          } catch {
            // not JSON
          }
          resolve({ status: res.statusCode, json });
        });
      }
    );
    req.setTimeout(0);
    req.on('error', reject);
    req.end(data);
  });

const transcriptOf = () => {
  const state = JSON.parse(
    fs.readFileSync(path.join(os.homedir(), '.claude', 'jobs', job, 'state.json'), 'utf8')
  );
  const root = path.join(os.homedir(), '.claude', 'projects');
  for (const dir of fs.readdirSync(root)) {
    const file = path.join(root, dir, `${state.sessionId}.jsonl`);
    if (fs.existsSync(file)) return file;
  }
  throw new Error(`no transcript for job ${job}`);
};

const fold = (text) => text.replace(/\s+/g, ' ').trim();
const promptsOf = (file) =>
  fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter((r) => r?.type === 'user' && !r.isMeta)
    .map((r) => {
      const c = r.message?.content;
      return typeof c === 'string'
        ? c
        : Array.isArray(c)
          ? c
              .filter((p) => p?.type === 'text')
              .map((p) => p.text)
              .join('\n')
          : '';
    });

const messageOf = (label, bytes) => {
  const filler = 'Zustelltest Füllung äöü ';
  let body = `AC2-${label}-START `;
  while (Buffer.byteLength(body) < bytes) body += filler;
  const per = Math.max(1, Math.ceil(body.length / lines));
  const chunks = [];
  for (let i = 0; i < body.length; i += per) chunks.push(body.slice(i, i + per));
  return `${chunks.join('\n')} AC2-${label}-ENDE`;
};

const run = Date.now().toString(36);
const sendOne = async (index, bytes) => {
  const label = `${run}-${index}`;
  const text = messageOf(label, bytes);
  const started = Date.now();
  const res = await post(`${api}/agents/${encodeURIComponent(job)}/reply`, {
    text,
    source: 'cli',
    from: 'ac2-regression',
  });
  return { label, text, res, took: Date.now() - started };
};
const sent = parallel
  ? await Promise.all(sizes.map((bytes, index) => sendOne(index, bytes)))
  : [];
if (!parallel) for (const [index, bytes] of sizes.entries()) sent.push(await sendOne(index, bytes));
// Give the job time to take a text whose Enter was late, so the check is not too strict
await new Promise((resolve) => setTimeout(resolve, settleMs));
const prompts = promptsOf(transcriptOf()).map(fold);
let failed = 0;
for (const { label, text, res, took } of sent) {
  const answer = res.json;
  const status = answer.id
    ? await (await fetch(`${api}/agents/delivery-queue/${encodeURIComponent(answer.id)}`)).json()
    : {};
  const want = fold(text);
  // exactly one prompt holds the whole text, and it holds nothing else (no merge with another)
  const whole = prompts.filter((p) => p.includes(want)).length;
  const alone = prompts.filter((p) => p === want).length;
  const pieces = prompts.filter((p) => p.includes(`AC2-${label}-START`)).length;
  const saysDelivered = answer.delivered === true || status.state === 'delivered';
  let verdict = 'ok';
  if (saysDelivered && whole === 0) verdict = 'LOST: reported delivered, not in transcript';
  else if (saysDelivered && whole > 1) verdict = 'DOUBLED: in the transcript more than once';
  else if (saysDelivered && alone !== 1) verdict = 'MERGED: shares its prompt with another text';
  else if (!saysDelivered && whole > 0 && status.state === 'dropped')
    verdict = 'DROPPED but arrived';
  if (verdict !== 'ok') failed += 1;
  console.log(
    JSON.stringify({
      label,
      bytes: Buffer.byteLength(text),
      http: res.status,
      answer: {
        delivered: answer.delivered,
        queued: answer.queued,
        unconfirmed: answer.unconfirmed,
      },
      status,
      inTranscript: { whole, alone, pieces },
      ms: took,
      verdict,
    })
  );
}
console.log(failed ? `RED: ${failed} message(s) not honest` : 'GREEN: every message honest');
process.exit(failed ? 1 : 0);
