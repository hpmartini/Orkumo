import { describe, it, expect } from 'vitest';
import { createReplyHandler } from '../server/services/agentMessages.js';

// T2 (contract addendum 06.12.): a reply to a job without a process goes past the queue
// (`replySession` resumes it); it must not say "sent" unless the job's transcript shows it
async function reply(outcome, marked = { file: 'f', size: 0 }) {
  const out = { status: 200, body: null };
  const res = {
    status(code) {
      out.status = code;
      return this;
    },
    json(body) {
      out.body = body;
    },
  };
  const handler = createReplyHandler({
    queue: {},
    liveJob: async () => null,
    replySession: async () => ({ delivered: true, mode: 'resume' }),
    confirm: { mark: async () => marked, wait: async () => outcome },
    sendError: (r, error) => r.status(error.status || 500).json({ error: error.message }),
  });
  await handler({ params: { id: 'job1' }, body: { text: 'hallo' } }, res);
  return out;
}

describe('reply to a job without a process (T2)', () => {
  it('is an error when the transcript does not show the message', async () => {
    const out = await reply('absent');
    expect(out.status).toBe(502);
    expect(out.body.error).toMatch(/not delivered/i);
  });

  it('is delivered once the transcript shows it', async () => {
    const out = await reply('confirmed');
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ delivered: true, receipt: 'transcript' });
  });

  it('a job whose transcript cannot be found is answered as before', async () => {
    const out = await reply('absent', null);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ delivered: true, mode: 'resume' });
  });
});
