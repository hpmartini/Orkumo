import React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentMap, MapCard } from '../components/AgentMap/types';

const state: { data: AgentMap | null; error: string | null; refresh: () => void } = {
  data: null,
  error: null,
  refresh: vi.fn(),
};
vi.mock('../components/AgentMap/useAgentMap', () => ({ useAgentMap: () => state }));

const { AgentMapView, domainColumns, formatRuntime } =
  await import('../components/AgentMap/AgentMapView');

const NOW = Date.parse('2026-12-09T22:00:00Z');
const card = (over: Partial<MapCard>): MapCard => ({
  key: over.id ?? 'k',
  kind: 'session',
  id: 'x',
  name: null,
  role: null,
  state: null,
  topic: null,
  startedAt: null,
  endedAt: null,
  updatedAt: null,
  attachId: null,
  noPaneReason: null,
  ...over,
});

const map: AgentMap = {
  generatedAt: NOW,
  sources: { postfach: 'ok' },
  nodes: [
    {
      id: 'Node_0',
      host: 'mac',
      local: true,
      clusterCoordinator: true,
      coordinator: card({
        id: 'c0000001',
        name: 'General-Director',
        state: 'blocked',
        topic: 'gd',
        startedAt: NOW - 3_600_000,
        attachId: 'c0000001',
      }),
      domains: [
        {
          id: 'app',
          label: 'app',
          orchestrator: card({
            id: 'd0000002',
            name: 'App-Orchestrator',
            state: 'working',
            startedAt: NOW - 600_000,
            attachId: 'd0000002',
          }),
          workers: [
            {
              ...card({
                id: 'DELTA',
                key: 'w1',
                name: 'DELTA',
                state: 'working',
                topic: 'demo-topic-d',
                startedAt: NOW - 120_000,
                noPaneReason: 'claude -p worker (mw start): no terminal pane',
              }),
              subagents: [
                card({
                  id: 's1',
                  key: 's1',
                  name: 'Review round 1',
                  state: 'done',
                  topic: 'mw:reviewer',
                  startedAt: NOW - 90_000,
                  endedAt: NOW - 30_000,
                }),
              ],
            },
            {
              ...card({
                id: 'BRAVO',
                key: 'w2',
                name: 'BRAVO',
                state: 'blocked',
                topic: 'ohne-kontexte',
              }),
              subagents: [],
            },
          ],
        },
        { id: 'website', label: 'website', orchestrator: null, workers: [] },
      ],
    },
  ],
};

function Location() {
  return <div data-testid="location">{useLocation().pathname + useLocation().search}</div>;
}
const renderView = () =>
  render(
    <MemoryRouter initialEntries={['/map']}>
      <AgentMapView active />
      <Location />
    </MemoryRouter>
  );

describe('AgentMapView', () => {
  beforeEach(() => {
    state.data = null;
    state.error = null;
  });

  it('formats runtimes and balances domain columns', () => {
    expect(formatRuntime(40_000)).toBe('40s');
    expect(formatRuntime(12 * 60_000)).toBe('12m');
    expect(formatRuntime(125 * 60_000)).toBe('2h 05m');
    expect(domainColumns(4, 1200)).toBe(4);
    expect(domainColumns(4, 620)).toBe(2);
    expect(domainColumns(3, 100)).toBe(1);
  });

  it('shows a loading state, then the error with Retry', async () => {
    const { rerender } = renderView();
    expect(screen.getByTestId('map-loading')).toBeInTheDocument();
    state.error = 'HTTP 500';
    rerender(
      <MemoryRouter>
        <AgentMapView active />
      </MemoryRouter>
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Agent map not loaded: HTTP 500');
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(state.refresh).toHaveBeenCalled();
  });

  it('shows an empty state without a node, no placeholder node', () => {
    state.data = { generatedAt: NOW, nodes: [], sources: { postfach: 'ok' } };
    renderView();
    expect(screen.getByTestId('map-empty')).toHaveTextContent(
      'No coordinator or domain orchestrator'
    );
    expect(screen.queryByTestId('map-node')).toBeNull();
  });

  it('cards show the name first, then state, runtime and topic; missing values as unknown', () => {
    state.data = map;
    renderView();
    const coordinator = screen.getByRole('button', { name: /Open pane of General-Director/ });
    expect(coordinator.textContent).toMatch(/^General-Directorblocked·1h 00mgd$/);
    const delta = screen
      .getAllByTestId('map-card')
      .find((c) => c.textContent?.startsWith('DELTA'))!;
    expect(delta).toHaveTextContent('working');
    expect(delta).toHaveTextContent('2m');
    expect(delta).toHaveTextContent('demo-topic-d');
    const appor = screen.getByRole('button', { name: /Open pane of App-Orchestrator/ });
    expect(appor).toHaveTextContent('topic unknown');
    expect(screen.getByRole('region', { name: 'Domain website' })).toHaveTextContent(
      'No orchestrator session for this domain'
    );
  });

  it('a stack opens and closes; collapsed it shows only the front card', async () => {
    state.data = map;
    renderView();
    const workers = screen.getByRole('group', { name: 'Workers of app' });
    expect(within(workers).getAllByTestId('map-card')).toHaveLength(1);
    await userEvent.click(within(workers).getByRole('button', { name: 'Show all 2' }));
    const open = within(workers).getAllByTestId('map-card');
    expect(open.map((c) => c.textContent?.slice(0, 5))).toEqual(['DELTA', 'BRAVO']);
    expect(open[1]).toHaveTextContent('runtime unknown');
    expect(open[1]).toHaveTextContent('blocked');
    await userEvent.click(within(workers).getByRole('button', { name: 'Collapse' }));
    expect(within(workers).getAllByTestId('map-card')).toHaveLength(1);
  });

  it('a click on a node opens its pane; claude -p workers have none', async () => {
    state.data = map;
    renderView();
    await userEvent.click(screen.getByRole('button', { name: /Open pane of App-Orchestrator/ }));
    expect(screen.getByTestId('location')).toHaveTextContent('/agents?attach=d0000002');
    const delta = screen
      .getAllByTestId('map-card')
      .find((c) => c.textContent?.startsWith('DELTA'))!;
    expect(delta.tagName).toBe('DIV');
    expect(delta).toHaveAttribute('title', 'claude -p worker (mw start): no terminal pane');
  });
});
