import { describe, expect, it } from 'vitest';
import {
  routeEntries,
  taggedText,
  threadTagForSender,
} from '../server/services/orchestratorThreads.js';

/**
 * A peer message (`orkumo send`) of a thread-bound agent belongs to that thread. The agent id
 * appears in two forms: `omp-<uuid>` (the row id) and the bare `<uuid>` (the session id). Both
 * are in `thread.agents`, so a lookup must not compare one form against the other.
 */
const AGENT = '01a21cba-035f-73b5-bb42-2b2fea1eca38';
const T0 = Date.parse('2026-11-24T09:00:00Z');
const TAG = '[Thread: Shop · Login]';

const thread = (agents, over = {}) => ({
  id: 't1',
  tag: TAG,
  name: { project: 'Shop', task: 'Login' },
  binding: null,
  parentKey: null,
  agents,
  createdAt: T0,
  readAt: T0,
  closed: false,
  commands: [],
  ...over,
});

const peer = (sender, text = 'done') => ({
  kind: 'user',
  key: 'k1',
  text: `[from agent ${sender} "worker" via orkumo send]\n\n${text}`,
  ts: T0 + 1000,
});

const answer = (text = 'the answer') => ({
  kind: 'answer',
  key: 'a1',
  text,
  first: text,
  ts: T0 + 2000,
});

describe('peer message of a bound agent', () => {
  it('reaches the thread of its agent, in either id form', () => {
    expect(routeEntries([peer(`omp-${AGENT}`)], [thread([`omp-${AGENT}`])], {})).toEqual(['t1']);
    expect(routeEntries([peer(AGENT)], [thread([AGENT])], {})).toEqual(['t1']);
  });

  it('reaches the thread when the two id forms differ', () => {
    expect(routeEntries([peer(AGENT)], [thread([`omp-${AGENT}`])], {})).toEqual(['t1']);
    expect(routeEntries([peer(`omp-${AGENT}`)], [thread([AGENT])], {})).toEqual(['t1']);
  });

  it('stays in the main chat when the agent belongs to no thread', () => {
    expect(
      routeEntries([peer(AGENT)], [thread(['omp-ffffffff-ffff-ffff-ffff-ffffffffffff'])], {})
    ).toEqual([null]);
  });
});

describe('the tag line of a sender', () => {
  it('is the tag of the thread that links it, in either id form', () => {
    expect(threadTagForSender([thread([`omp-${AGENT}`])], AGENT)).toBe(TAG);
    expect(threadTagForSender([thread([AGENT])], `omp-${AGENT}`)).toBe(TAG);
  });

  it('is null when no thread links the sender', () => {
    expect(threadTagForSender([thread(['omp-ffffffff-ffff-ffff-ffff-ffffffffffff'])], AGENT)).toBe(
      null
    );
    expect(threadTagForSender([], AGENT)).toBe(null);
  });

  it('is null when several threads link the sender: an ambiguous one stays in the main chat', () => {
    const other = thread([AGENT], { id: 't2', tag: '[Thread: Shop · Cart]' });
    expect(threadTagForSender([thread([AGENT]), other], AGENT)).toBe(null);
  });

  it('is null for a closed thread: it takes no new messages', () => {
    expect(threadTagForSender([thread([AGENT], { closed: true })], AGENT)).toBe(null);
  });
});

describe('the delivered text of a bound agent', () => {
  it('carries the tag line behind the sender header, so the chat routes it there', () => {
    const tagged = taggedText(peer(`omp-${AGENT}`).text, TAG);
    expect(tagged.startsWith(`[from agent omp-${AGENT} "worker" via orkumo send]\n${TAG}`)).toBe(
      true
    );
    expect(
      routeEntries([{ ...peer(`omp-${AGENT}`), text: tagged }], [thread([AGENT])], {})
    ).toEqual(['t1']);
  });

  it('carries the tag line in front of a message the user typed', () => {
    expect(taggedText('[Status answer] Login (entry l1)', TAG)).toBe(
      `${TAG}\n[Status answer] Login (entry l1)`
    );
  });

  it('is the text unchanged when the sender belongs to no thread', () => {
    expect(taggedText('hello', null)).toBe('hello');
  });
});

describe('the status answer of a bound task', () => {
  it('stays in the thread of its task', () => {
    const bound = thread([AGENT], { binding: { project: 'p1', task: 't1' } });
    const typed = {
      kind: 'user',
      key: 'u1',
      text: `${TAG}\n[Status answer] Login (entry l1)`,
      ts: T0 + 1000,
    };
    expect(routeEntries([typed], [bound], {})).toEqual(['t1']);
  });

  it('stays in the main chat when its task has no thread', () => {
    const typed = {
      kind: 'user',
      key: 'u1',
      text: '[Status answer] Login (entry l1)',
      ts: T0 + 1000,
    };
    expect(routeEntries([typed], [thread([AGENT])], {})).toEqual([null]);
  });
});

describe('the answer after a thread-routed message', () => {
  it('stays in the thread', () => {
    const tagged = taggedText(peer(`omp-${AGENT}`).text, TAG);
    expect(
      routeEntries([{ ...peer(`omp-${AGENT}`), text: tagged }, answer()], [thread([AGENT])], {})
    ).toEqual(['t1', 't1']);
  });

  it('stays in the main chat when the message before it did', () => {
    expect(
      routeEntries(
        [peer(AGENT), answer()],
        [thread(['omp-ffffffff-ffff-ffff-ffff-ffffffffffff'])],
        {}
      )
    ).toEqual([null, null]);
  });
});
