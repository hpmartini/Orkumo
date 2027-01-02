import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fetchAgentViewSettings, fetchAgents, updateAgentViewSettings } from './agentsApi';
import { resetMarks } from './agentMarks';
import { resetAgentTarget, setAgentTarget } from '../utils/agentTarget';
import { fetchThreads, undoTidy } from './orchestratorApi';

// Two instances behind one fetch: this machine (A) and a peer (B), each with its own settings
const PEER = '/modules/mesh/peer/laptop';
const row = (id: string, sessionId: string) => ({ id, sessionId, kind: 'interactive', cwd: '/p' });
type Settings = { orchestrators: string[]; orchestratorRoles: Record<string, string> };
let settings: Record<string, Settings>;
let calls: string[];
let peerDown: boolean;

beforeEach(() => {
  resetAgentTarget();
  resetMarks();
  calls = [];
  peerDown = false;
  settings = {
    '': { orchestrators: ['uuid-a'], orchestratorRoles: { 'uuid-a': 'ceo' } },
    [PEER]: { orchestrators: ['uuid-b'], orchestratorRoles: { 'uuid-b': 'cto' } },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url).replace(/^.*?\/api/, '');
      const target = path.startsWith(PEER) ? PEER : '';
      const route = path.slice(target.length);
      calls.push(`${init?.method ?? 'GET'} ${target ? 'B' : 'A'} ${route}`);
      if (target && peerDown) throw new TypeError('offline');
      if (route.startsWith('/settings/agent-view')) {
        if (init?.method === 'PUT')
          settings[target] = { ...settings[target], ...JSON.parse(String(init.body)) };
        return new Response(JSON.stringify(settings[target]));
      }
      const sessions = [row('interactive-7', target ? 'uuid-b' : 'uuid-a')];
      return new Response(JSON.stringify({ sessions }));
    })
  );
});
afterEach(() => vi.unstubAllGlobals());

const listBoth = async () => {
  const a = (await fetchAgents()).sessions[0];
  setAgentTarget(PEER);
  const b = (await fetchAgents()).sessions[0];
  return { a, b };
};
const puts = () => calls.filter((c) => c.startsWith('PUT'));

describe('orchestrator marks per instance (#364)', () => {
  it('shows the marks and roles of both instances', async () => {
    await listBoth();
    const view = await fetchAgentViewSettings();
    expect(view.orchestrators).toEqual(['uuid-a', 'uuid-b']);
    expect(view.orchestratorRoles).toEqual({ 'uuid-a': 'ceo', 'uuid-b': 'cto' });
  });

  it('a role or a mark of a peer session is saved on the peer, this machine keeps its own', async () => {
    await listBoth();
    const view = await fetchAgentViewSettings();
    const saved = await updateAgentViewSettings({
      orchestratorRoles: { ...view.orchestratorRoles, 'uuid-b': 'qa' },
    });
    expect(saved.orchestratorRoles).toEqual({ 'uuid-a': 'ceo', 'uuid-b': 'qa' });
    expect(settings[PEER]).toMatchObject({ orchestratorRoles: { 'uuid-b': 'qa' } });
    expect(settings[''].orchestratorRoles).toEqual({ 'uuid-a': 'ceo' });

    await updateAgentViewSettings({ orchestrators: ['uuid-a'], orchestratorRoles: {} });
    expect(settings[PEER]).toMatchObject({ orchestrators: [], orchestratorRoles: {} });
    expect(settings[''].orchestrators).toEqual(['uuid-a']);
  });

  it('other settings and marks of this machine do not touch the peer', async () => {
    await listBoth();
    await fetchAgentViewSettings();
    calls = [];
    await updateAgentViewSettings({ notifications: false });
    await updateAgentViewSettings({ orchestrators: ['uuid-a', 'uuid-b', 'new-job'] });
    setAgentTarget('');
    expect(puts().filter((c) => c.includes(' A '))).toHaveLength(2);
  });

  it('marks the view has not read yet survive a mark set before', async () => {
    await listBoth();
    await updateAgentViewSettings({ orchestrators: ['uuid-a', 'uuid-b'] });
    expect(settings[PEER].orchestrators).toEqual(['uuid-b']);
    expect(settings[PEER].orchestratorRoles).toEqual({ 'uuid-b': 'cto' });
  });

  it('an offline peer does not hold up this machine; a change to it fails instead of landing here', async () => {
    await listBoth();
    await fetchAgentViewSettings();
    peerDown = true;
    expect((await fetchAgentViewSettings()).orchestrators).toEqual(['uuid-a', 'uuid-b']);
    await expect(updateAgentViewSettings({ orchestrators: ['uuid-a'] })).rejects.toThrow();
    expect(settings[''].orchestrators).toEqual(['uuid-a']);
  });

  it('the same row id on both machines asks its own instance for threads', async () => {
    const { a, b } = await listBoth();
    calls = [];
    await fetchThreads(a.id);
    await fetchThreads(b.id);
    await undoTidy(b.id);
    expect(calls).toEqual([
      'GET A /orchestrator/threads?session=interactive-7',
      'GET B /orchestrator/threads?session=interactive-7',
      'POST B /orchestrator/threads/undo',
    ]);
  });
});
