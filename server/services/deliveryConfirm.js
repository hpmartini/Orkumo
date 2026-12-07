/**
 * Receipt for a message typed into a Claude background job: the message counts as delivered only
 * when the job's transcript shows it as a new prompt (a `user` entry, or a `queue-operation` that
 * queued it for the running turn). Typing alone proves nothing: on 05.12. two messages were typed
 * and reported "delivered", but one sat in the job's prompt without its Enter and one vanished
 * (docs/konzept-nachrichtenzustellung.md, "Ist-Ablauf").
 *
 * `mark(target)` notes where the transcript ends before the typing; `wait(target, mark, text)`
 * reads what was written after it until the text shows up or the time is over:
 * - 'confirmed': a new entry contains the whole text (whitespace folded; a lost first character
 *   of the sender line `[from agent …` is tolerated, the message itself is complete)
 * - 'partial': a new entry contains the start of the text but not all of it (cut while typing)
 * - 'absent': nothing of it arrived
 */
import fsp from 'fs/promises';
import { defaultLocate, sessionIdOf } from './deliveryProbe.js';

const fold = (text) =>
  String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();

/** The text of a transcript record that carries a prompt, else null */
export function promptTextOf(record) {
  if (!record || typeof record !== 'object') return null;
  if (record.type === 'queue-operation' && record.operation === 'enqueue') {
    return typeof record.content === 'string' ? record.content : null;
  }
  if (record.type !== 'user' || record.isMeta) return null;
  const content = record.message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  const texts = content.filter((part) => part?.type === 'text').map((part) => part.text ?? '');
  return texts.length ? texts.join('\n') : null;
}

/** How a message shows up in the prompts written after the mark */
export function matchPrompt(prompts, text) {
  const want = fold(text);
  if (!want) return 'confirmed';
  // the sender header is the same for every message of a sender: the head is taken after it
  const head = want.replace(/^\[from agent [^\]]*\]\s*/, '').slice(1, 61);
  let partial = false;
  for (const prompt of prompts) {
    const got = fold(prompt);
    // a lost first character is tolerated for the sender header only, never for a short answer
    if (got.includes(want) || (want.startsWith('[') && got.includes(want.slice(1))))
      return 'confirmed';
    if (head.length >= 20 && got.includes(head)) partial = true;
  }
  return partial ? 'partial' : 'absent';
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {object} deps
 * @param {() => Promise<object[]>} deps.listRows the agent rows (agentService.currentSessions)
 * @param {typeof defaultLocate} [deps.locate] the transcript of a session
 * @param {number} [deps.waitMs] how long `wait` looks for the message
 * @param {number} [deps.pollMs]
 */
export function createDeliveryConfirm({
  listRows,
  locate = defaultLocate,
  waitMs = 15000,
  pollMs = 500,
  now = Date.now,
  pause = sleep,
}) {
  const fileOf = async (target) => {
    const rows = (await listRows()) ?? [];
    const row = rows.find((r) => r.kind === 'background' && r.id === target.id) ?? null;
    const sessionId = sessionIdOf(row);
    if (!sessionId) return null;
    return locate('claude', sessionId, { cwd: row.cwd ?? null, jobId: target.id });
  };

  const sizeOf = async (file) => {
    try {
      return (await fsp.stat(file)).size;
    } catch {
      return null;
    }
  };

  /** The prompts written to `file` after byte `offset` */
  const promptsAfter = async (file, offset) => {
    let raw;
    try {
      const handle = await fsp.open(file, 'r');
      try {
        const { size } = await handle.stat();
        if (size <= offset) return [];
        const buffer = Buffer.alloc(size - offset);
        await handle.read(buffer, 0, buffer.length, offset);
        raw = buffer.toString('utf8');
      } finally {
        await handle.close();
      }
    } catch {
      return [];
    }
    const prompts = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const text = promptTextOf(JSON.parse(line));
        if (text) prompts.push(text);
      } catch {
        // a line still being written
      }
    }
    return prompts;
  };

  /** Where the transcript of the target ends now; null when it cannot be found (no receipt then) */
  const mark = async (target) => {
    const file = await fileOf(target).catch(() => null);
    if (!file) return null;
    const size = await sizeOf(file);
    return size === null ? null : { file, size };
  };

  const wait = async (target, marked, text, { ms = waitMs } = {}) => {
    if (!marked) return 'absent';
    const until = now() + ms;
    let outcome = 'absent';
    for (;;) {
      outcome = matchPrompt(await promptsAfter(marked.file, marked.size), text);
      if (outcome === 'confirmed' || now() >= until) return outcome;
      await pause(pollMs);
    }
  };

  return { mark, wait };
}
