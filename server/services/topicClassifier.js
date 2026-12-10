/**
 * Which topic a chat message belongs to, decided by a small fast model over the subscription
 * login (`claude -p --model haiku`), outside the orchestrator's context: the agent never sees the
 * call. Never an API key: the child's environment drops it (spec docs/specs/threads-themen.md).
 */
import { spawn } from 'child_process';
import os from 'os';
import { resolveClaudeBinary } from './agentService.js';
import { slugify } from './threadTopics.js';

export const TOPIC_MODEL = 'haiku';
/** A hung call ends as "not assigned"; the message stays where it is */
export const CLASSIFY_TIMEOUT_MS = 10_000;
const TEXT_MAX = 1500;
const CANDIDATES_MAX = 30;

/**
 * The child's environment: no API key (subscription only), and nothing that would make it act as
 * an agent of this machine (Postfach address, pane, job dir); no telemetry or update check, which
 * halves a call (measured p50 2.3 s → 1.4 s) and keeps it under the 3 s bound of AC-7
 */
export function classifierEnv(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (
      /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|POSTFACH_|ORKUMO_|CLAUDE_JOB_DIR|CLAUDE_CODE_SESSION_ID|CLAUDECODE)/.test(
        k
      )
    )
      continue;
    out[k] = v;
  }
  out.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
  return out;
}

const SYSTEM = [
  'You assign one chat message to exactly one topic. Messages may be in German or English.',
  'The candidates are the open topic threads, each with a reference (T1, T2, ...).',
  'Answer with one line of JSON only, no Markdown:',
  '{"topic":"T<n>" or "new" or "none","slug":"short-slug","name":"Short name","confidence":0.0-1.0}',
  '"new": a topic no candidate covers (give slug and name, in the language of the message). "none": small talk without a topic.',
  'confidence: how sure the assignment is; high only when it is clear.',
].join('\n');

export const classifierArgs = () => [
  '-p',
  '--model',
  TOPIC_MODEL,
  '--setting-sources',
  '',
  '--strict-mcp-config',
  '--tools',
  '',
  '--no-session-persistence',
  '--system-prompt',
  SYSTEM,
];

/**
 * @param {{ message: string, candidates: { id: string, slug?: string|null, name: string, hint?: string }[] }} input
 * @returns {{ prompt: string, refs: Map<string, string> }} refs: T<n> → thread id
 */
export function buildPrompt({ message, candidates }) {
  const refs = new Map();
  const lines = candidates.slice(0, CANDIDATES_MAX).map((c, i) => {
    const ref = `T${i + 1}`;
    refs.set(ref, c.id);
    const hint = c.hint ? ` (${String(c.hint).replace(/\s+/g, ' ').slice(0, 120)})` : '';
    return `- ${ref}: ${c.name}${c.slug ? ` [${c.slug}]` : ''}${hint}`;
  });
  const text = String(message ?? '').slice(0, TEXT_MAX);
  return {
    prompt: `Candidates:\n${lines.join('\n') || '(none)'}\n\nMessage:\n${text}\n`,
    refs,
  };
}

const clamp = (n) => Math.max(0, Math.min(1, Number.isFinite(n) ? n : 0));

/**
 * The model's answer as a verdict: `thread` (an existing id), `newTopic` ({ slug, name }) or
 * neither (no topic). Throws on anything that is no verdict
 */
export function parseVerdict(stdout, refs) {
  const json = String(stdout ?? '').match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new Error('no verdict');
  const raw = JSON.parse(json);
  const confidence = clamp(Number(raw.confidence));
  const topic = String(raw.topic ?? '').trim();
  if (refs.has(topic)) return { thread: refs.get(topic), newTopic: null, confidence };
  if (topic === 'new') {
    const name = String(raw.name ?? raw.slug ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60);
    const slug = slugify(raw.slug || name);
    if (!slug) throw new Error('new topic without a name');
    return { thread: null, newTopic: { slug, name: name || slug }, confidence };
  }
  return { thread: null, newTopic: null, confidence };
}

/**
 * The classifier the server uses: one `claude -p` per message, killed after `timeoutMs`.
 * `bin`/`spawnFn` are seams for tests; `env` is the server's environment
 */
export function createClassifier({
  bin = resolveClaudeBinary,
  spawnFn = spawn,
  timeoutMs = CLASSIFY_TIMEOUT_MS,
  env = process.env,
} = {}) {
  return function classify(input) {
    const { prompt, refs } = buildPrompt(input);
    const binary = typeof bin === 'function' ? bin() : bin;
    if (!binary) return Promise.reject(new Error('claude not found'));
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const child = spawnFn(binary, classifierArgs(), {
        cwd: os.tmpdir(),
        env: classifierEnv(env),
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      let out = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('classifier timed out'));
      }, timeoutMs);
      child.stdout.on('data', (d) => (out += d));
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) return reject(new Error(`classifier exited ${code}`));
        try {
          resolve({ ...parseVerdict(out, refs), ms: Date.now() - started });
        } catch (e) {
          reject(e);
        }
      });
      child.stdin.end(prompt);
    });
  };
}
