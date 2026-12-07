import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createDeliveryQueue } from '../server/services/deliveryQueue.js';
import {
  createDeliveryConfirm,
  matchPrompt,
  promptTextOf,
} from '../server/services/deliveryConfirm.js';
import { attachPieces } from '../server/services/agentService.js';

const JOB = { via: 'reply', id: 'job1' };
const PANE = { via: 'pane', paneId: 'p1' };

/**
 * A fake job: `typed` collects what the queue typed, `prompt` is what stands in its input box,
 * `transcript` the prompts it sent. `lose` decides what happens to a typing: 'enter' keeps the
 * text in the box without sending it (05.12., 18:08 and 18:54), 'all' loses it (17:57), 'cut'
 * sends only its start.
 */
function fakeJob() {
  const job = { typed: [], prompt: '', transcript: [], lose: null, enters: 0 };
  job.deliver = async (_target, text) => {
    job.typed.push(text);
    if (job.lose === 'all') return;
    if (job.lose === 'cut') {
      job.transcript.push(text.slice(0, 70));
      return;
    }
    job.prompt += text;
    if (job.lose !== 'enter') {
      job.transcript.push(job.prompt);
      job.prompt = '';
    }
  };
  job.confirm = {
    applies: (target, record) => target.via !== 'pane' && record.source !== 'answer',
    mark: async () => ({ at: job.transcript.length }),
    wait: async (_target, marked, text) => matchPrompt(job.transcript.slice(marked.at), text),
    resubmit: async () => {
      job.enters += 1;
      if (job.prompt) {
        job.transcript.push(job.prompt);
        job.prompt = '';
      }
    },
  };
  return job;
}

function setup(job, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-confirm-'));
  const onGone = vi.fn();
  const queue = createDeliveryQueue({
    file: path.join(dir, 'q.json'),
    probe: async () => ({ running: true, busy: false, dialog: false, turns: 0 }),
    deliver: job.deliver,
    confirm: job.confirm,
    onGone,
    log: { warn: vi.fn() },
    ...options,
  });
  queue.start();
  return { queue, onGone, file: path.join(dir, 'q.json') };
}

describe('deliveryQueue - receipt from the target transcript (AC-2)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reports delivered once the transcript shows the message', async () => {
    const job = fakeJob();
    const { queue } = setup(job);
    const res = await queue.submit(JOB, 'hallo welt', { source: 'cli' });
    expect(res.delivered).toBe(true);
    expect(queue.status(res.id)).toMatchObject({ state: 'delivered', receipt: 'transcript' });
  });

  it('a text whose Enter got lost is sent with Enter alone, not typed twice', async () => {
    const job = fakeJob();
    job.lose = 'enter';
    const { queue } = setup(job);
    const res = await queue.submit(JOB, 'langer text', { source: 'cli' });
    expect(res.delivered).toBe(true);
    expect(job.typed).toEqual(['langer text']);
    expect(job.enters).toBe(1);
    expect(job.transcript).toEqual(['langer text']);
  });

  it('a lost message is not delivered: it waits, is typed again and arrives', async () => {
    const job = fakeJob();
    job.lose = 'all';
    const { queue } = setup(job, { retryMs: 5000 });
    const res = await queue.submit(JOB, 'auftrag', { source: 'cli' });
    expect(res).toMatchObject({ delivered: false, queued: true, unconfirmed: true });
    expect(queue.status(res.id)).toMatchObject({ state: 'held', attempts: 1 });

    job.lose = null;
    await vi.advanceTimersByTimeAsync(6000);
    expect(queue.status(res.id)).toMatchObject({ state: 'delivered', receipt: 'transcript' });
    expect(job.transcript).toEqual(['auftrag']);
  });

  it('after the last attempt the message is dropped, reported and kept in full', async () => {
    const job = fakeJob();
    job.lose = 'all';
    const { queue, onGone } = setup(job, { retryMs: 1000, maxAttempts: 2 });
    const long = 'x'.repeat(800);
    const res = await queue.submit(JOB, long, { source: 'cli', from: 'proxy' });
    await vi.advanceTimersByTimeAsync(3000);
    expect(queue.status(res.id)).toMatchObject({ state: 'dropped' });
    expect(queue.status(res.id).reason).toMatch(/not confirmed .* after 2 attempts/);
    expect(onGone).toHaveBeenCalledWith(expect.objectContaining({ key: 'job:job1', count: 1 }));
    // the whole text stays retrievable (`orkumo inbox <id>`), not the 500-character preview
    expect(queue.message(res.id)).toMatchObject({ text: long, complete: true });
  });

  it('a message that arrived cut off is dropped at once, not typed again', async () => {
    const job = fakeJob();
    job.lose = 'cut';
    const { queue, onGone } = setup(job);
    const text =
      'Anfang der Nachricht, die viel länger ist als siebzig Zeichen und dann noch weiter geht';
    const res = await queue.submit(JOB, text, { source: 'cli' });
    expect(res).toMatchObject({ delivered: false, queued: false });
    expect(res.reason).toMatch(/cut off/);
    expect(job.typed).toHaveLength(1);
    expect(onGone).toHaveBeenCalled();
  });

  it('panes and dialog answers keep the delivery without receipt', async () => {
    const job = fakeJob();
    job.lose = 'all';
    const { queue } = setup(job);
    expect((await queue.submit(PANE, 'an pane', { source: 'cli' })).delivered).toBe(true);
    expect(
      (await queue.submit({ via: 'reply', id: 'j2' }, '1', { source: 'answer' })).delivered
    ).toBe(true);
  });

  it('a message that arrives late is not typed a second time', async () => {
    const job = fakeJob();
    job.lose = 'all';
    const { queue } = setup(job, { retryMs: 5000 });
    const res = await queue.submit(JOB, 'spät', { source: 'cli' });
    expect(res).toMatchObject({ delivered: false, queued: true, unconfirmed: true });
    // the first typing shows up after the receipt gave up (a slow target)
    job.transcript.push('spät');
    await vi.advanceTimersByTimeAsync(6000);
    expect(queue.status(res.id)).toMatchObject({ state: 'delivered', receipt: 'transcript' });
    expect(job.typed).toEqual(['spät']);
    expect(job.transcript).toEqual(['spät']);
  });

  it('a job whose transcript cannot be found gets nothing typed and no "delivered"', async () => {
    const job = fakeJob();
    job.confirm.mark = async () => null;
    const { queue, onGone } = setup(job, { retryMs: 1000, maxAttempts: 2 });
    const res = await queue.submit(JOB, 'ohne quittung', { source: 'cli' });
    expect(res.delivered).toBe(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(queue.status(res.id)).toMatchObject({ state: 'dropped' });
    expect(job.typed).toEqual([]);
    expect(onGone).toHaveBeenCalled();
  });

  it('the attempts survive a restart', async () => {
    const job = fakeJob();
    job.lose = 'all';
    const { queue, file } = setup(job, { retryMs: 60_000 });
    const res = await queue.submit(JOB, 'bleibt', { source: 'cli' });
    queue.stop();
    const again = createDeliveryQueue({
      file,
      probe: async () => ({ running: true }),
      deliver: job.deliver,
      log: { warn: vi.fn() },
    });
    expect(again.status(res.id)).toMatchObject({ state: 'held', attempts: 1 });
  });
});

describe('matchPrompt', () => {
  it('another message of the same sender is no partial arrival', () => {
    const hdr = '[from agent w1 "Worker: Login und Logout überarbeiten" via orkumo send]\n\n';
    expect(
      matchPrompt([`${hdr}Erste Meldung zum Stand`], `${hdr}Zweite Meldung, ganz anders`)
    ).toBe('absent');
  });

  it('a one-character message is not confirmed by any prompt', () => {
    expect(matchPrompt(['hallo'], 'x')).toBe('absent');
    expect(matchPrompt(['was anderes'], 'ja')).toBe('absent');
  });

  it('folds whitespace and tolerates a lost first character', () => {
    expect(matchPrompt(['a  b\nc'], 'a b c')).toBe('confirmed');
    expect(matchPrompt(['from agent x] hallo'], '[from agent x] hallo')).toBe('confirmed');
  });
  it('tells a cut message from an absent one', () => {
    const text = 'x'.repeat(30) + 'y'.repeat(100);
    expect(matchPrompt([text.slice(0, 90)], text)).toBe('partial');
    expect(matchPrompt(['etwas anderes'], text)).toBe('absent');
    expect(matchPrompt([], text)).toBe('absent');
  });
  it('finds a message merged with the next one (18:29, 20:03)', () => {
    expect(matchPrompt(['erste nachricht zweite nachricht'], 'zweite nachricht')).toBe('confirmed');
  });
});

describe('promptTextOf', () => {
  it('reads user prompts and queued prompts, not tool results or meta entries', () => {
    expect(promptTextOf({ type: 'user', message: { content: 'hi' } })).toBe('hi');
    expect(
      promptTextOf({ type: 'user', message: { content: [{ type: 'text', text: 'a' }] } })
    ).toBe('a');
    expect(
      promptTextOf({ type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } })
    ).toBe(null);
    expect(promptTextOf({ type: 'user', isMeta: true, message: { content: 'x' } })).toBe(null);
    expect(promptTextOf({ type: 'queue-operation', operation: 'enqueue', content: 'q' })).toBe('q');
  });
});

describe('createDeliveryConfirm on a real transcript file', () => {
  it('confirms what was appended after the mark only', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'confirm-file-'));
    const file = path.join(dir, 's.jsonl');
    const line = (text) => `${JSON.stringify({ type: 'user', message: { content: text } })}\n`;
    fs.writeFileSync(file, line('alt'));
    const confirm = createDeliveryConfirm({
      listRows: async () => [{ kind: 'background', id: 'job1', sessionId: 's' }],
      locate: async () => file,
      waitMs: 0,
    });
    const marked = await confirm.mark(JOB);
    expect(await confirm.wait(JOB, marked, 'alt')).toBe('absent');
    fs.appendFileSync(file, line('neu angekommen'));
    expect(await confirm.wait(JOB, marked, 'neu angekommen')).toBe('confirmed');
  });
});

describe('attachPieces', () => {
  it('cuts the keys below 1024 bytes without splitting characters or Shift+Enter', () => {
    const encoded = `${'ä'.repeat(300)}\x1b[13;2u${'b'.repeat(600)}`;
    const pieces = attachPieces(encoded, 256);
    expect(pieces.join('')).toBe(encoded);
    for (const piece of pieces) expect(Buffer.byteLength(piece)).toBeLessThanOrEqual(256);
    expect(pieces.some((p) => p.includes('\x1b[13;2u'))).toBe(true);
  });
});
