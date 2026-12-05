// AC-4 (docs/konzept-nachrichtenzustellung.md): a message of level "info" starts no turn; the pane
// of its agent shows it with its metadata (id, sender, status, time, duration, tokens) and opens
// its whole text on a click
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';

const list = vi.fn();
const one = vi.fn();
vi.mock('../services/agentsApi', () => ({
  fetchMailbox: () => list(),
  fetchMailMessage: (id: string) => one(id),
}));

import { usePaneMailbox, mailMeta } from '../components/PaneMailbox';

const MSG = {
  id: 'm-1',
  to: { id: 'bc23915a', key: 'job:bc23915a' },
  from: { id: '676f4815', name: 'worker NACHR' },
  status: 'working',
  createdAt: '2026-12-05T21:00:00.000Z',
  durationMs: 25 * 60000,
  tokens: 1234,
  chars: 42,
  preview: 'Zwischenstand: Tests grün',
  readAt: null,
};
const pane = (paneId: string, id = paneId) => ({
  paneId,
  orchestrator: true,
  role: null,
  session: { id },
});

describe('usePaneMailbox', () => {
  beforeEach(() => {
    list.mockReset();
    one.mockReset();
  });

  it('shows the unread count of the pane agent, opens the list and the whole text', async () => {
    list.mockResolvedValue({ messages: [MSG, { ...MSG, id: 'm-2', to: { id: 'other' } }] });
    one.mockResolvedValue({ ...MSG, kind: 'info', text: 'Zwischenstand: Tests grün\n\nVolltext' });
    const { result } = renderHook(() => usePaneMailbox());
    const p = pane('agent-bc23915a-1', 'bc23915a');
    await waitFor(() => expect(list).toHaveBeenCalled());

    // the job's message counts for its attach pane; a message for another agent does not
    await waitFor(() => {
      render(<>{result.current.renderPaneActions(p)}</>);
      expect(screen.getByRole('button', { name: /Inbox 1 unread/ })).toBeInTheDocument();
    });
    act(() => fireEvent.click(screen.getByRole('button', { name: /Inbox 1 unread/ })));

    render(<>{result.current.renderPaneView(p)}</>);
    expect(screen.getByText(/worker NACHR/)).toBeInTheDocument();
    expect(screen.getByText(/25 min/)).toBeInTheDocument();
    expect(screen.getByText(/1,234 tokens/)).toBeInTheDocument();
    act(() => fireEvent.click(screen.getByRole('button', { name: /Zwischenstand/ })));
    await waitFor(() => expect(screen.getByText(/Volltext/)).toBeInTheDocument());
    expect(one).toHaveBeenCalledWith('m-1');
  });

  it('offers no button and no view to an agent without messages', async () => {
    list.mockResolvedValue({ messages: [] });
    const { result } = renderHook(() => usePaneMailbox());
    await waitFor(() => expect(list).toHaveBeenCalled());
    expect(result.current.renderPaneActions(pane('omp-1'))).toBeNull();
    expect(result.current.renderPaneView(pane('omp-1'))).toBeNull();
  });

  it('names what is not known instead of inventing it', () => {
    expect(mailMeta({ ...MSG, from: null, status: null, durationMs: null, tokens: null })).toEqual([
      'm-1',
      'from unknown',
      'status unknown',
      expect.any(String),
      'duration unknown',
      'tokens unknown',
    ]);
  });
});
