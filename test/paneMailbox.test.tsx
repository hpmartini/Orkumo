// AC-4 (docs/konzept-nachrichtenzustellung.md): a message of level "info" starts no turn; the pane
// of its agent shows it with its metadata (id, sender, status, time, duration, tokens) and opens
// its whole text on a click
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';

const list = vi.fn();
const one = vi.fn();
const save = vi.fn();
vi.mock('../services/agentsApi', () => ({
  fetchMailbox: (q?: string) => list(q),
  fetchMailMessage: (id: string) => one(id),
  updateMail: (ids: string[], change: object) => save(ids, change),
}));

import { AgentsProvider } from '@hpmartini/agents-ui';
import type { AgentsTransport, AgentsHost } from '@hpmartini/agents-ui';
import { usePaneMailbox, mailMeta } from '../components/PaneMailbox';

const openFile = vi.fn(async () => ({}));
const transport = { files: { openFile } } as unknown as AgentsTransport;
const host = { toast: { info: vi.fn(), error: vi.fn() } } as unknown as AgentsHost;
/** Rendered where Orkumo renders it: inside the agents-ui provider (ChatMarkdown, file opening) */
const inHost = (node: React.ReactNode) =>
  render(
    <AgentsProvider transport={transport} host={host}>
      {node}
    </AgentsProvider>
  );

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
    save.mockResolvedValue({ messages: [] });
    const { result } = renderHook(() => usePaneMailbox());
    const p = pane('agent-bc23915a-1', 'bc23915a');
    await waitFor(() => expect(list).toHaveBeenCalled());

    // the job's message counts for its attach pane; a message for another agent does not
    await waitFor(() => {
      render(<>{result.current.renderPaneActions(p)}</>);
      expect(screen.getByRole('button', { name: /Inbox 1 unread/ })).toBeInTheDocument();
    });
    act(() => fireEvent.click(screen.getByRole('button', { name: /Inbox 1 unread/ })));

    inHost(<>{result.current.renderPaneView(p)}</>);
    const row = screen.getByRole('button', { name: /Zwischenstand/ });
    expect(row).toHaveTextContent(/worker NACHR/);
    expect(row).toHaveTextContent(/25 min/);
    expect(row).toHaveTextContent(/1,234 tokens/);
    act(() => fireEvent.click(row));
    await waitFor(() => expect(screen.getByText(/Volltext/)).toBeInTheDocument());
    expect(one).toHaveBeenCalledWith('m-1');
  });

  it('keeps the count in a narrow pane, the word stays in the label', async () => {
    list.mockResolvedValue({ messages: [MSG] });
    const { result } = renderHook(() => usePaneMailbox());
    const p = { ...pane('agent-bc23915a-1', 'bc23915a'), compact: true };
    await waitFor(() => {
      render(<>{result.current.renderPaneActions(p)}</>);
      expect(screen.getByRole('button', { name: /Inbox 1 unread/ })).toBeInTheDocument();
    });
    const button = screen.getAllByRole('button', { name: /Inbox 1 unread/ }).at(-1)!;
    expect(button).toHaveTextContent('1/1');
    expect(button).not.toHaveTextContent('Inbox');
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

// Inbox-Komfort (briefings/2026-12-09-orkumo-inbox-komfort.md): the inbox as Hape uses it
describe('inbox comfort', () => {
  const at = (minAgo: number) => new Date(Date.now() - minAgo * 60000).toISOString();
  const m = (id: string, preview: string, extra: object = {}) => ({
    ...MSG,
    id,
    to: { id: 'p1' },
    preview,
    createdAt: at(Number(id.slice(2)) * 10),
    ...extra,
  });
  const MAIL = [
    m('m-1', 'APPOR: rc.103 ist raus', {
      from: { id: 'o', name: 'APPOR: Orchestrator', cwd: '/repo' },
    }),
    m('m-2', 'STATUS: THRD läuft', { from: { id: 't', name: 'THRD: Thread-Panel' } }),
    m('m-3', 'APPOR: Retro vergeben', {
      from: { id: 'o', name: 'APPOR: Orchestrator' },
      readAt: at(1),
    }),
  ];

  /** Button and view of one pane, re-rendered on every hook change, like the agents-ui pane */
  function Pane() {
    const box = usePaneMailbox();
    const p = pane('p1');
    return (
      <AgentsProvider transport={transport} host={host}>
        {box.renderPaneActions(p)}
        {box.renderPaneView(p)}
      </AgentsProvider>
    );
  }
  const openInbox = async () => {
    render(<Pane />);
    fireEvent.click(await screen.findByRole('button', { name: /^Inbox/ }));
    return screen.getByLabelText('Inbox');
  };
  const rows = () =>
    screen
      .getAllByRole('button', { name: /APPOR:|STATUS:/ })
      .filter((b) => b.closest('li'))
      .map((b) => b.textContent ?? '');

  beforeEach(() => {
    localStorage.clear();
    list.mockReset();
    one.mockReset();
    save.mockReset();
    openFile.mockClear();
    list.mockImplementation(async (q?: string) => ({
      messages: q ? MAIL.filter((x) => x.id === 'm-3') : MAIL,
    }));
    save.mockResolvedValue({ messages: [] });
  });

  it('AC-2 groups by topic, agent or type, switchable and collapsible', async () => {
    await openInbox();
    const groupHeads = () =>
      screen
        .getAllByRole('button', { expanded: true })
        .filter((b) => b.closest('section') && !b.closest('li'));
    expect(groupHeads().map((b) => b.textContent)).toEqual([
      expect.stringMatching(/^APPOR2/),
      expect.stringMatching(/^THRD1/),
    ]);
    fireEvent.change(screen.getByLabelText('Group'), { target: { value: 'type' } });
    expect(groupHeads().map((b) => b.textContent?.replace(/\d.*/, ''))).toEqual(['Info', 'Status']);
    fireEvent.change(screen.getByLabelText('Group'), { target: { value: 'agent' } });
    fireEvent.click(screen.getByRole('button', { name: /^APPOR: Orchestrator/ }));
    expect(rows()).toHaveLength(1); // collapsed group hides its messages
    expect(JSON.parse(localStorage.getItem('orkumo.inbox.prefs') ?? '{}').group).toBe('agent');
  });

  it('AC-3 searches the whole text on the server, filters read/type/agent/time and sorts', async () => {
    await openInbox();
    fireEvent.change(screen.getByLabelText('Group'), { target: { value: 'none' } });
    expect(rows()).toHaveLength(3);
    fireEvent.change(screen.getByLabelText('Search all messages'), { target: { value: 'nadel' } });
    await waitFor(() => expect(rows()).toEqual([expect.stringContaining('Retro')]));
    expect(list).toHaveBeenCalledWith('nadel');
    fireEvent.click(screen.getAllByRole('button', { name: /Clear filters/ })[0]);
    await waitFor(() => expect(rows()).toHaveLength(3));

    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'unread' } });
    expect(rows()).toHaveLength(2);
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'all' } });
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'Status' } });
    expect(rows()).toEqual([expect.stringContaining('THRD läuft')]);
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Agent'), { target: { value: 'APPOR: Orchestrator' } });
    expect(rows()).toHaveLength(2);
    fireEvent.change(screen.getByLabelText('Agent'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: 'hour' } });
    expect(rows()).toHaveLength(3);
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: 'any' } });

    expect(rows()[0]).toContain('rc.103'); // newest first
    fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'oldest' } });
    expect(rows()[0]).toContain('Retro');
    fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'unread' } });
    expect(rows()[2]).toContain('Retro');
  });

  it('AC-4 renders Markdown; web links open in a new window, a path click opens the file', async () => {
    one.mockResolvedValue({
      ...MAIL[0],
      kind: 'info',
      text: '**fett** und https://github.com/x/y/pull/1\n\n- Bericht: `docs/a.md`',
    });
    await openInbox();
    fireEvent.click(screen.getByRole('button', { name: /rc\.103/ }));
    expect((await screen.findByText('fett')).tagName).toBe('STRONG');
    const web = screen.getByRole('link', { name: 'https://github.com/x/y/pull/1' });
    expect(web).toHaveAttribute('target', '_blank');
    fireEvent.click(screen.getByRole('link', { name: 'docs/a.md' }));
    expect(openFile).toHaveBeenCalledWith('docs/a.md', '/repo', expect.any(Object));
  });

  it('AC-5 read/unread, archive and bulk actions are saved on the server', async () => {
    await openInbox();
    fireEvent.change(screen.getByLabelText('Group'), { target: { value: 'none' } });
    fireEvent.click(screen.getByLabelText('Select all shown'));
    fireEvent.click(screen.getByRole('button', { name: 'Mark read' }));
    expect(save).toHaveBeenLastCalledWith(['m-1', 'm-2', 'm-3'], { read: true });
    expect(screen.getByRole('button', { name: /Inbox 0 unread of 3/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mark unread' }));
    expect(save).toHaveBeenLastCalledWith(['m-1', 'm-2', 'm-3'], { read: false });
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    expect(save).toHaveBeenLastCalledWith(['m-1', 'm-2', 'm-3'], { archived: true });
    expect(screen.getByText(/every message is archived/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Archive 3/ }));
    fireEvent.click(screen.getByLabelText('Select all shown'));
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    expect(save).toHaveBeenLastCalledWith(['m-1', 'm-2', 'm-3'], { archived: false });
  });

  it('AC-6 j/k, Enter, e, u, x and / work from the keyboard, ? shows the help', async () => {
    one.mockResolvedValue({ ...MAIL[1], kind: 'info', text: 'Volltext zwei' });
    const view = await openInbox();
    fireEvent.change(screen.getByLabelText('Group'), { target: { value: 'none' } });
    const key = (k: string) => fireEvent.keyDown(view, { key: k });
    key('j');
    key('Enter');
    expect(await screen.findByText('Volltext zwei')).toBeInTheDocument();
    expect(one).toHaveBeenCalledWith('m-2');
    key('u');
    expect(save).toHaveBeenLastCalledWith(['m-2'], { read: false });
    key('k');
    key('e');
    expect(save).toHaveBeenLastCalledWith(['m-1'], { archived: true });
    expect(view).toHaveFocus();
    key('x');
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    key('?');
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toHaveTextContent(/Archive/);
    key('Escape');
    expect(screen.queryByRole('dialog')).toBeNull();
    key('/');
    expect(screen.getByLabelText('Search all messages')).toHaveFocus();
  });

  it('AC-6 keeps its keys from the agents rail, Enter on a button stays a click', async () => {
    const view = await openInbox();
    const rail = vi.fn();
    document.addEventListener('keydown', rail, true);
    try {
      fireEvent.keyDown(view, { key: '?' });
      fireEvent.keyDown(view, { key: 'ArrowDown' });
      fireEvent.keyDown(screen.getByRole('button', { name: 'Keyboard shortcuts' }), {
        key: 'Enter',
      });
      expect(rail.mock.calls.map(([e]) => (e as KeyboardEvent).key)).toEqual(['Enter']);
      expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
      expect(one).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', rail, true);
    }
  });

  it('AC-7 a broken saved setting falls back to its default instead of breaking the view', async () => {
    localStorage.setItem(
      'orkumo.inbox.prefs',
      JSON.stringify({ range: 'decade', group: 'x', sort: 1 })
    );
    try {
      await openInbox();
      expect(screen.getByLabelText('Time')).toHaveValue('any');
      expect(screen.getByLabelText('Group')).toHaveValue('topic');
      expect(screen.getByRole('button', { name: /rc\.103/ })).toBeInTheDocument();
    } finally {
      localStorage.removeItem('orkumo.inbox.prefs');
    }
  });

  it('AC-7 says when the list is stale and lets you retry; a failed message says why', async () => {
    one.mockRejectedValue(new Error('Unknown message id'));
    await openInbox();
    fireEvent.click(screen.getByRole('button', { name: /rc\.103/ }));
    expect(
      await screen.findByText(/Could not load the message: Unknown message id/)
    ).toBeInTheDocument();
    list.mockRejectedValue(new Error('Failed to fetch'));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5200));
    });
    expect(screen.getByText(/Could not refresh the inbox: Failed to fetch/)).toBeInTheDocument();
    list.mockResolvedValue({ messages: MAIL });
    fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
    await waitFor(() => expect(screen.queryByText(/Could not refresh/)).toBeNull());
  }, 10000);
});
