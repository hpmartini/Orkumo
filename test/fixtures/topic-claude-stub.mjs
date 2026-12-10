#!/usr/bin/env node
// Stub of the `claude` binary at the process boundary (tests and the e2e instance only):
// `agents --json` lists the sessions of STUB_SESSIONS (a JSON file), `-p` answers as the topic
// model would, by keywords of the message. Every `-p` call is logged with whether an API key
// reached it (STUB_LOG). Never used against the live app.
import fs from 'fs';

const args = process.argv.slice(2);
const log = (o) => process.env.STUB_LOG && fs.appendFileSync(process.env.STUB_LOG, `${JSON.stringify(o)}\n`);
if (!args.includes('-p')) {
  if (args.includes('--bg')) {
    console.log('backgrounded · job12345 · stub');
    process.exit(0);
  }
  process.stdout.write(process.env.STUB_SESSIONS ? fs.readFileSync(process.env.STUB_SESSIONS, 'utf8') : '[]');
  process.exit(0);
}
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const [head, message = ''] = input.split('\nNachricht:\n');
  const candidates = [...head.matchAll(/^- (T\d+): (.+?)(?: \[([^\]]+)\])?(?: \(|$)/gm)].map((m) => ({
    ref: m[1],
    name: m[2].toLowerCase(),
    slug: m[3] ?? null,
  }));
  log({
    model: args[args.indexOf('--model') + 1],
    apiKey: process.env.ANTHROPIC_API_KEY ? 'set' : 'unset',
    postfach: Object.keys(process.env).some((k) => k.startsWith('POSTFACH_')),
    tools: args[args.indexOf('--tools') + 1],
    message: message.trim().slice(0, 80),
  });
  const m = message.toLowerCase();
  const delay = Number(process.env.STUB_DELAY_MS || 0);
  const answer = (o) => setTimeout(() => console.log(JSON.stringify(o)), delay);
  if (m.includes('model-down')) process.exit(1);
  const known = candidates.find(
    (c) => c.slug && m.includes(c.slug.toLowerCase().replace(/-/g, ' '))
  ) ?? candidates.find((c) => c.name.split(' · ').some((part) => part.length > 3 && m.includes(part)));
  if (m.includes('newsletter')) return answer({ topic: 'new', slug: 'newsletter', name: 'Newsletter', confidence: 0.93 });
  if (m.includes('offsite')) return answer({ topic: 'new', slug: 'team-offsite', name: 'Team offsite', confidence: 0.92 });
  if (m.includes('vielleicht') || m.includes('maybe'))
    return answer({ topic: known ? known.ref : 'new', slug: 'unklar', name: 'Unklar', confidence: 0.6 });
  if (known) return answer({ topic: known.ref, confidence: 0.95 });
  if (m.includes('onboarding')) return answer({ topic: 'new', slug: 'onboarding-guide', name: 'Onboarding guide', confidence: 0.9 });
  answer({ topic: 'none', confidence: 0.2 });
});
