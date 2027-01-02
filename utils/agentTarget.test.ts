import { describe, it, expect, beforeEach } from 'vitest';
import {
  agentApiUrl,
  agentWsUrl,
  getAgentTarget,
  pinTarget,
  resetAgentTarget,
  rowIdOn,
  serverId,
  setAgentTarget,
  targetOf,
} from './agentTarget';
import { API_BASE_URL } from './apiConfig';

const PEER = '/modules/mesh/peer/laptop';

beforeEach(resetAgentTarget);

describe('agentTarget', () => {
  it('accepts only "" or a module prefix', () => {
    for (const bad of [
      '/agents',
      'http://evil',
      '/modules/../x',
      '/modules/a/../../agents',
      '/modules/mesh/./x',
      '/modules/Mesh',
      '//x',
    ]) {
      setAgentTarget(bad);
      expect(getAgentTarget()).toBe('');
    }
    setAgentTarget(PEER);
    expect(getAgentTarget()).toBe(PEER);
  });

  it('routes /agents paths to the current target, ids to the target they were seen on', () => {
    pinTarget('local1', '');
    setAgentTarget(PEER);
    pinTarget('peer1', PEER);
    expect(agentApiUrl('/agents?cwd=x')).toBe(`${API_BASE_URL}${PEER}/agents?cwd=x`);
    expect(agentApiUrl('/agents/local1/stop')).toBe(`${API_BASE_URL}/agents/local1/stop`);
    setAgentTarget('');
    expect(agentApiUrl('/agents/peer1/logs?lines=60')).toBe(
      `${API_BASE_URL}${PEER}/agents/peer1/logs?lines=60`
    );
    expect(agentApiUrl('/agents/chat/view', 'peer1')).toBe(
      `${API_BASE_URL}${PEER}/agents/chat/view`
    );
    expect(agentWsUrl('peer1')).toMatch(new RegExp(`${PEER}/pty$`));
    expect(agentWsUrl('local1')).toMatch(/\/api\/pty$/);
  });

  it('chat ids: /agents/chat/<id>/... uses the chat id; first seen target wins', () => {
    pinTarget('c1', PEER);
    pinTarget('c1', '');
    expect(targetOf('c1')).toBe(PEER);
    expect(agentApiUrl('/agents/chat/c1/stream')).toBe(
      `${API_BASE_URL}${PEER}/agents/chat/c1/stream`
    );
    expect(agentApiUrl('/agents/chat')).toBe(`${API_BASE_URL}/agents/chat`);
  });

  it('the same terminal id on two machines stays two sessions, each on its own instance (#364)', () => {
    const here = rowIdOn('interactive-4711', '');
    const there = rowIdOn('interactive-4711', PEER);
    expect(here).toBe('interactive-4711');
    expect(there).not.toBe(here);
    for (const picked of ['', PEER]) {
      resetAgentTarget(); // nothing pinned: also right after a reload
      pinTarget(here, '');
      setAgentTarget(picked);
      expect(agentApiUrl(`/agents/${encodeURIComponent(here)}/stop`)).toBe(
        `${API_BASE_URL}/agents/interactive-4711/stop`
      );
      expect(agentApiUrl(`/agents/${encodeURIComponent(there)}/logs?lines=6`)).toBe(
        `${API_BASE_URL}${PEER}/agents/interactive-4711/logs?lines=6`
      );
      expect(agentWsUrl(there)).toMatch(new RegExp(`${PEER}/pty$`));
      expect(agentWsUrl(here)).toMatch(/\/api\/pty$/);
    }
    expect(serverId(there)).toBe('interactive-4711');
  });

  it('random ids and pane ids are not touched', () => {
    for (const id of ['a1b2c3d4', 'interactive-1798818096216', 'omp-01a2'])
      expect(rowIdOn(id, PEER)).toBe(id);
  });
});
