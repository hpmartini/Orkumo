import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import {
  agentThreadName,
  createThreadStore,
  emptyThreads,
  routeEntries,
  taggedText,
  threadTagForSender,
  threadView,
} from '../server/services/orchestratorThreads.js';

/**
 * The threads of a real orchestrator chat, anonymised: the same shape (counts, auto names with
 * the prompt prefix, threads without agents, one topic with more than one thread, empty threads)
 */
const fixture = JSON.parse(
  fs.readFileSync(path.resolve('test/fixtures/orchestrator-threads.json'), 'utf8')
);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fixture-'));
/** The fixture as a thread file of a store */
const storeOf = () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'threads'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'threads', 'lead.json'), JSON.stringify(fixture));
  return createThreadStore(dir);
};

const open = (threads) => threads.filter((t) => !t.closed);

describe('the threads of a real chat (anonymised fixture)', () => {
  it('has the shape of the real one', () => {
    expect(fixture.threads).toHaveLength(24);
    expect(fixture.threads.filter((t) => t.autoName)).toHaveLength(21);
    expect(fixture.threads.filter((t) => !t.agents.length)).toHaveLength(15);
    expect(fixture.threads.filter((t) => t.closed)).toHaveLength(2);
    expect(fixture.threads.filter((t) => t.renamed)).toHaveLength(2);
    expect(fixture.threads.filter((t) => t.binding)).toHaveLength(1);
  });

  it('counts the open threads', () => {
    expect(open(fixture.threads)).toHaveLength(22);
  });

  it('closes the empty threads made by the server', () => {
    const store = storeOf();
    const before = open(store.list('lead')).length;
    const empty = emptyThreads(store.list('lead'));
    expect(empty.length).toBeGreaterThan(0);
    store.closeEmpty('lead');
    expect(open(store.list('lead')).length).toBe(before - empty.length);
  });

  it('shows the closed threads in the closed list', () => {
    const store = storeOf();
    const before = open(store.list('lead')).length;
    store.closeEmpty('lead');
    expect(open(store.list('lead')).length).toBeLessThan(before);
  });

  it('joins the thread of its topic when an agent is started again, whatever it is called', () => {
    const store = storeOf();
    const [first] = store.list('lead');
    const before = store.list('lead').length;
    const start = (agent, name) =>
      store.addAgentThreads(
        'lead',
        [{ agents: [agent], name, topic: 'topic-x', now: Date.now() }],
        {
          start: true,
        }
      );
    expect(start('omp-first-agent', { ...first.name })).toHaveLength(1);
    expect(start('omp-new-agent', { project: first.name.project, task: 'Another title' })).toEqual(
      []
    );
    expect(store.list('lead')).toHaveLength(before + 1);
    const joined = store.list('lead').find((t) => t.agents.includes('omp-new-agent'));
    expect(joined.agents).toEqual(['omp-first-agent', 'omp-new-agent']);
  });

  it('opens a thread of its own when only the display name matches an old thread', () => {
    const store = storeOf();
    const [first] = store.list('lead');
    const before = store.list('lead').length;
    const added = store.addAgentThreads(
      'lead',
      [{ agents: ['omp-new-agent'], name: { ...first.name }, topic: 'topic-y', now: Date.now() }],
      { start: true }
    );
    expect(added).toHaveLength(1);
    expect(store.list('lead')).toHaveLength(before + 1);
  });

  it('tells the request that made a thread', () => {
    const withOrigin = fixture.threads.find((t) => t.origin);
    expect(withOrigin.origin).toMatchObject({ from: 'agent' });
    expect(threadView(withOrigin, null).origin).toMatchObject({
      text: withOrigin.origin.text,
      at: withOrigin.origin.at,
    });
  });

  it('names a thread after the topic, not after the prompt', () => {
    const auto = fixture.threads.find((t) => t.autoName && t.agents.length);
    const agent = auto.agents[0].replace(/^omp-/, '');
    expect(
      agentThreadName({ name: 'Fix the login', prompt: 'Fix the login button' }, 'Shop')
    ).toEqual({ project: 'Shop', task: 'Fix the login' });
    expect(
      agentThreadName({ name: 'Fix the login button', prompt: 'Fix the login button' }, 'Shop')
    ).toBe(null);
    expect(agent.length).toBeGreaterThan(8);
  });

  it('routes the message of a bound agent into its thread', () => {
    const bound = fixture.threads.find((t) => t.agents.length && !t.closed);
    const sender = bound.agents[0].replace(/^omp-/, '');
    const tag = threadTagForSender([bound], sender);
    expect(tag).toBe(bound.tag);
    const text = taggedText(`[from agent ${sender} "worker" via orkumo send]\n\ndone`, tag);
    expect(
      routeEntries([{ kind: 'user', key: 'u1', text, ts: bound.createdAt + 10 }], [bound], {})
    ).toEqual([bound.id]);
  });
});
