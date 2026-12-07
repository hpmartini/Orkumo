import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createDeliveryQueue } from '../server/services/deliveryQueue.js';

/**
 * T1 (contract addendum 06.12.): a background job in `blocked` + `needsAsk` idles at its prompt,
 * so the probe lets the queue type. When the job swallows the typed text (05.12.), the send must
 * not report "delivered". The confirm stub reads a fake transcript, like deliveryConfirm does.
 */
describe('T1 - blocked job with needsAsk', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('a text the blocked job swallows is not reported delivered', async () => {
    const transcript = [];
    const typed = [];
    const queue = createDeliveryQueue({
      file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-t1-')), 'q.json'),
      // what deliveryProbe reports for state 'blocked', needsAsk, idle at its prompt
      probe: async () => ({ running: true, busy: false, dialog: false, turns: 0 }),
      deliver: async (_target, text) => {
        typed.push(text);
      },
      confirm: {
        applies: () => true,
        mark: async () => ({ at: transcript.length }),
        wait: async (_target, marked, text) =>
          transcript.slice(marked.at).some((t) => t.includes(text)) ? 'confirmed' : 'absent',
        resubmit: async () => {},
      },
      onGone: vi.fn(),
      log: { warn: vi.fn() },
      retryMs: 5000,
    });
    queue.start();

    const res = await queue.submit({ via: 'reply', id: 'blocked-job' }, 'antwort an t1', {
      source: 'cli',
    });

    expect(typed).toEqual(['antwort an t1']);
    expect(res.delivered).toBe(false);
    expect(queue.status(res.id)?.state).not.toBe('delivered');
  });
});
