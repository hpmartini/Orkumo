/**
 * A peer message of an agent that works in a thread carries the tag line of that thread, so the
 * chat routes it into the thread instead of the main chat. The tag goes into the text before the
 * message reaches the delivery queue: the route body lives in server/services/agentMessages.js
 * (#373), the tag line of a thread in server/services/orchestratorThreads.js.
 */
import { describe, expect, it } from 'vitest';
import { createPaneMessageHandler } from '../server/services/agentMessages.js';
import { taggedText, threadTagForSender } from '../server/services/orchestratorThreads.js';

/** The agent of the thread: its id appears in two forms, both name the same agent */
const AGENT = '01a21cba-035f-73b5-bb42-2b2fea1eca38';
const TAG = '[Thread: Shop · Login]';

const thread = (agents) => ({
  id: 't1',
  tag: TAG,
  agents,
  closed: false,
});

/**
 * The tag of the thread that links the sender, the way server/index.js builds it: the text of a
 * peer message gets the tag line, a message without a sender keeps its text
 */
const tagPeerMessage = async (req) => {
  const from = req.body.from;
  if (!from) return req.body.text;
  const tag = threadTagForSender([thread([AGENT])], from);
  return tag ? taggedText(req.body.text, tag) : req.body.text;
};

/** The handler over a queue that records what it submits */
const handlerOver = (submitted) =>
  createPaneMessageHandler({
    queue: {
      submit: async (target, text, options) => {
        submitted.push({ target, text, options });
        return { delivered: true, queued: false };
      },
    },
    paneHasPty: () => true,
    tagPeerMessage,
  });

const request = (body) => ({ params: { paneId: 'p1' }, body });

describe('a peer message of a bound agent', () => {
  it('reaches the queue with the tag line of its thread', async () => {
    const submitted = [];
    const res = { status: () => res, json: () => res };
    await handlerOver(submitted)(
      request({
        text: '[from agent omp-1 "worker" via orkumo send]\n\ndone',
        from: `omp-${AGENT}`,
      }),
      res
    );
    expect(submitted).toHaveLength(1);
    expect(submitted[0].text).toBe(`[from agent omp-1 "worker" via orkumo send]\n${TAG}\ndone`);
    expect(submitted[0].options).toMatchObject({ from: `omp-${AGENT}` });
  });

  it('keeps the text unchanged when no thread links the sender', async () => {
    const submitted = [];
    const res = { status: () => res, json: () => res };
    await handlerOver(submitted)(
      request({ text: 'hello', from: 'omp-ffffffff-ffff-ffff-ffff-ffffffffffff' }),
      res
    );
    expect(submitted[0].text).toBe('hello');
  });

  it('keeps the text unchanged when the message has no sender', async () => {
    const submitted = [];
    const res = { status: () => res, json: () => res };
    await handlerOver(submitted)(request({ text: 'hello' }), res);
    expect(submitted[0].text).toBe('hello');
  });
});
