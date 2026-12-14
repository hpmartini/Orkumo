import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { CommandPaletteProvider, isMac } from '../components/CommandPalette/CommandPaletteProvider';
import { GlobalSearchProvider } from '../components/GlobalSearch/GlobalSearchProvider';

const searchChord = { key: 'k', metaKey: isMac, ctrlKey: !isMac };
const paletteChord = { key: 'p', metaKey: isMac, ctrlKey: !isMac };

const sources = [
  { id: 'sessions', label: 'Sessions', docs: 1 },
  { id: 'transcripts', label: 'Transcripts', docs: 2 },
  { id: 'memories', label: 'Memories', docs: 1 },
];
const hits = [
  {
    id: 'sessions:s1',
    source: 'sessions',
    title: 'Fix review flow',
    titleHits: [4, 5, 6, 7, 8, 9],
    context: 'Claude Code · orkumo · working',
    snippet: 'Fix review flow',
    preview: 'Fix review flow\n/repo/orkumo',
    ts: Date.now(),
    ref: { kind: 'session', harness: 'claude', sessionId: 's1', attachId: 'job-1', cwd: '/r' },
    score: 9,
  },
  {
    id: 'transcripts:t1',
    source: 'transcripts',
    title: 'Plan the review rounds',
    titleHits: [9, 10, 11, 12, 13, 14],
    context: 'Claude Code · orkumo',
    snippet: '… the review rounds stay at two …',
    preview: 'TRANSCRIPT PREVIEW BODY',
    ts: Date.now(),
    ref: { kind: 'session', harness: 'claude', sessionId: 't1', cwd: '/r' },
    score: 7,
  },
  {
    id: 'memories:m1',
    source: 'memories',
    title: 'Review max two rounds',
    titleHits: [0, 1, 2, 3, 4, 5],
    context: 'Memory · orkumo',
    snippet: 'Review max two rounds',
    preview: 'MEMORY PREVIEW BODY',
    ts: Date.now(),
    ref: { kind: 'memories', name: 'review.md' },
    score: 5,
  },
];

const Where = () => {
  const loc = useLocation();
  return <output aria-label="location">{loc.pathname + loc.search}</output>;
};

function renderApp() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <CommandPaletteProvider>
        <GlobalSearchProvider>
          <input aria-label="field" />
          <div className="xterm">
            <textarea aria-label="terminal" />
          </div>
          <Routes>
            <Route path="*" element={<Where />} />
          </Routes>
        </GlobalSearchProvider>
      </CommandPaletteProvider>
    </MemoryRouter>
  );
}

let fetchMock: ReturnType<typeof vi.fn>;

function respond(body: unknown, ok = true) {
  fetchMock.mockImplementation(async () => ({
    ok,
    status: ok ? 200 : 500,
    json: async () => body,
  }));
}

async function typeQuery(text: string) {
  fireEvent.change(screen.getByRole('combobox', { name: /search everywhere/i }), {
    target: { value: text },
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
  // jsdom has no layout; the dialog keeps the active row in view
  window.Element.prototype.scrollIntoView = vi.fn();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  respond({ hits, sources, tookMs: 3, docs: 4 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('global search (Cmd/Ctrl+K)', () => {
  it('opens from a plain field and from inside a terminal', () => {
    renderApp();
    fireEvent.keyDown(screen.getByLabelText('field'), searchChord);
    expect(screen.getByRole('dialog', { name: /search everywhere/i })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('combobox', { name: /search everywhere/i }), {
      key: 'Escape',
    });
    expect(screen.queryByRole('dialog', { name: /search everywhere/i })).toBeNull();
    // Ctrl+K is readline kill-line in a terminal: there Windows/Linux take Ctrl+Shift+K (like Cmd+P)
    fireEvent.keyDown(screen.getByLabelText('terminal'), { ...searchChord, shiftKey: !isMac });
    expect(screen.getByRole('dialog', { name: /search everywhere/i })).toBeTruthy();
  });

  it('groups hits by source with their context and previews the active hit', async () => {
    renderApp();
    fireEvent.keyDown(screen.getByLabelText('field'), searchChord);
    await typeQuery('review');
    const list = await screen.findByRole('listbox', { name: /results/i });
    const groups = within(list).getAllByRole('group');
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual([
      'Sessions',
      'Transcripts',
      'Memories',
    ]);
    expect(within(groups[0]).getByText('Claude Code · orkumo · working')).toBeTruthy();
    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/search?q=review');
    const preview = screen.getByRole('region', { name: /preview/i });
    expect(preview.textContent).toContain('/repo/orkumo');
    const input = screen.getByRole('combobox', { name: /search everywhere/i });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(preview.textContent).toContain('TRANSCRIPT PREVIEW BODY');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(preview.textContent).toContain('MEMORY PREVIEW BODY');
  });

  it('filters by source through a chip and sends the filter to the server', async () => {
    renderApp();
    fireEvent.keyDown(screen.getByLabelText('field'), searchChord);
    await typeQuery('review');
    await screen.findByRole('listbox', { name: /results/i });
    fireEvent.click(screen.getByRole('button', { name: /^Memories/ }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    const last = String(fetchMock.mock.calls.at(-1)?.[0]);
    expect(last).toContain('sources=memories');
    expect(screen.getByRole('button', { name: /^Memories/ }).getAttribute('aria-pressed')).toBe(
      'true'
    );
  });

  it('shows an error state with the reason when the search fails', async () => {
    respond({ error: 'index unavailable' }, false);
    renderApp();
    fireEvent.keyDown(screen.getByLabelText('field'), searchChord);
    await typeQuery('review');
    expect((await screen.findByRole('alert')).textContent).toMatch(/index unavailable/);
  });

  it('names a bodiless server error once, not "Search failed" twice', async () => {
    respond({}, false);
    renderApp();
    fireEvent.keyDown(screen.getByLabelText('field'), searchChord);
    await typeQuery('review');
    const alert = (await screen.findByRole('alert')).textContent ?? '';
    expect(alert).toMatch(/500/);
    expect(alert.match(/Search failed/g)).toHaveLength(1);
  });

  it('Retry searches again and keeps the keyboard in the dialog', async () => {
    respond({ error: 'index unavailable' }, false);
    renderApp();
    fireEvent.keyDown(screen.getByLabelText('field'), searchChord);
    await typeQuery('review');
    const retry = within(await screen.findByRole('alert')).getByRole('button', { name: 'Retry' });
    respond({ hits, sources, tookMs: 1, docs: 4 });
    retry.focus();
    fireEvent.click(retry);
    expect(await screen.findByRole('listbox', { name: 'Results' })).toBeTruthy();
    // the button is gone with the alert; focus must not fall to <body>, or Esc stops closing
    expect(document.activeElement).toBe(
      screen.getByRole('combobox', { name: 'Search everywhere' })
    );
  });

  it('drops the searching hint once the query is cleared mid-search', async () => {
    // the request never settles: clearing the field aborts it, the hint must not stay behind
    fetchMock.mockImplementation(() => new Promise(() => {}));
    renderApp();
    fireEvent.keyDown(screen.getByLabelText('field'), searchChord);
    await typeQuery('review');
    expect(screen.getAllByText('Searching…').length).toBeGreaterThan(0);
    await typeQuery('');
    expect(screen.queryAllByText('Searching…')).toEqual([]);
  });

  it('shows an empty state when nothing matches', async () => {
    respond({ hits: [], sources, tookMs: 1, docs: 4 });
    renderApp();
    fireEvent.keyDown(screen.getByLabelText('field'), searchChord);
    await typeQuery('zzzz');
    expect(await screen.findByText(/no matches for “zzzz”/i)).toBeTruthy();
  });

  it('Enter on a session opens it in Agents and remembers the query as recent', async () => {
    renderApp();
    fireEvent.keyDown(screen.getByLabelText('field'), searchChord);
    await typeQuery('review');
    await screen.findByRole('listbox', { name: /results/i });
    fireEvent.keyDown(screen.getByRole('combobox', { name: /search everywhere/i }), {
      key: 'Enter',
    });
    await waitFor(() =>
      expect(screen.getByLabelText('location').textContent).toBe('/agents?attach=job-1')
    );
    expect(screen.queryByRole('dialog', { name: /search everywhere/i })).toBeNull();
    fireEvent.keyDown(screen.getByLabelText('field'), searchChord);
    const recent = screen.getByRole('listbox', { name: /recent searches/i });
    expect(within(recent).getByText('review')).toBeTruthy();
  });

  it('matches palette commands as their own group', async () => {
    renderApp();
    fireEvent.keyDown(screen.getByLabelText('field'), searchChord);
    await typeQuery('search every');
    const list = await screen.findByRole('listbox', { name: /results/i });
    const commands = within(list).getByRole('group', { name: 'Commands' });
    // Matched letters are split into highlight spans, so compare the text, not a single node
    expect(commands.textContent).toContain('Search everywhere');
  });

  it('is listed in the Cmd+P palette', () => {
    renderApp();
    fireEvent.keyDown(screen.getByLabelText('field'), paletteChord);
    fireEvent.change(screen.getByPlaceholderText(/Search commands/), {
      // One word: a highlighted space has no accessible text in jsdom
      target: { value: 'everywhere' },
    });
    expect(screen.getByRole('option', { name: /Search everywhere/ })).toBeTruthy();
  });
});
