import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { History, RotateCw, Search } from 'lucide-react';
import { rankCommands, type PaletteCommand } from '../../utils/commandPalette';
import { useDialogA11y } from '@hpmartini/agents-ui/components/CommandPalette/useDialogA11y';
import { HighlightedTitle } from '../CommandPalette/CommandPalette';
import { searchEverywhere, type SearchHit, type SearchSource } from '../../services/searchApi';

interface GlobalSearchProps {
  open: boolean;
  onClose: () => void;
  getCommands: () => PaletteCommand[];
  onOpenSession: (attachId: string) => void;
}

const RECENT_KEY = 'orkumo.globalSearch.recent';
const RECENT_MAX = 8;
const DEBOUNCE_MS = 120;
const COMMANDS_LIMIT = 6;

function loadRecent(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function saveRecent(query: string): void {
  const q = query.trim();
  if (!q) return;
  const next = [q, ...loadRecent().filter((r) => r !== q)].slice(0, RECENT_MAX);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Private mode or full storage: recents are a convenience, the search still works
  }
}

/** One selectable row: a server hit or a palette command */
type Row =
  | { kind: 'hit'; hit: SearchHit }
  | { kind: 'command'; command: PaletteCommand; indices: number[] };

interface Group {
  id: string;
  label: string;
  rows: { row: Row; index: number }[];
}

const formatDate = (ts: number | null) =>
  ts ? new Date(ts).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';

/** Cmd/Ctrl+K: read-only search over every agent-related source, grouped by origin. */
export const GlobalSearch: React.FC<GlobalSearchProps> = ({
  open,
  onClose,
  getCommands,
  onOpenSession,
}) => {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<string[]>([]);
  const [hits, setHits] = useState<SearchHit[]>([]);
  // Kept across opens: the chips stay put while the next query loads
  const [sources, setSources] = useState<SearchSource[]>([]);
  const [status, setStatus] = useState<'idle' | 'loading' | 'error' | 'done'>('idle');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [recent, setRecent] = useState<string[]>([]);
  const [retry, setRetry] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setFilter([]);
    setHits([]);
    setStatus('idle');
    setNotice('');
    setActiveIndex(0);
    setRecent(loadRecent());
  }, [open]);

  const text = query.trim();
  useEffect(() => {
    if (!open) return;
    // the previous run's cleanup aborted its request, whose catch then skips the status update
    if (!text) {
      setStatus('idle');
      return;
    }
    const ctrl = new AbortController();
    setStatus('loading');
    const timer = setTimeout(() => {
      searchEverywhere(text, filter, ctrl.signal)
        .then((res) => {
          setHits(res.hits);
          if (res.sources.length) setSources(res.sources);
          setStatus('done');
          setActiveIndex(0);
        })
        .catch((err: unknown) => {
          if (ctrl.signal.aborted) return;
          setError(err instanceof Error ? err.message : String(err));
          setStatus('error');
        });
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [open, text, filter, retry]);

  // Snapshot per open, like the palette: sources register by effect and rarely change while open
  const commands = useMemo(() => (open ? getCommands() : []), [open, getCommands]);

  const groups = useMemo<Group[]>(() => {
    if (!text) return [];
    let index = 0;
    const out: Group[] = [];
    const labels = new Map(sources.map((s) => [s.id, s.label]));
    const bySource = new Map<string, SearchHit[]>();
    for (const hit of hits) bySource.set(hit.source, [...(bySource.get(hit.source) ?? []), hit]);
    // Group order follows the server's source order, so it never jumps between keystrokes
    const order = [...sources.map((s) => s.id), ...bySource.keys()].filter(
      (id, i, all) => bySource.has(id) && all.indexOf(id) === i
    );
    for (const id of order) {
      out.push({
        id,
        label: labels.get(id) ?? id,
        rows: (bySource.get(id) ?? []).map((hit) => ({
          row: { kind: 'hit', hit },
          index: index++,
        })),
      });
    }
    // Commands are a source of their own; a source filter means the user wants data, not actions
    if (filter.length === 0 && status !== 'error') {
      const ranked = rankCommands(commands, text).slice(0, COMMANDS_LIMIT);
      if (ranked.length) {
        out.push({
          id: 'commands',
          label: 'Commands',
          rows: ranked.map(({ command, indices }) => ({
            row: { kind: 'command', command, indices },
            index: index++,
          })),
        });
      }
    }
    return out;
  }, [text, hits, sources, filter, status, commands]);

  const rows = useMemo(() => groups.flatMap((g) => g.rows.map((r) => r.row)), [groups]);
  const showRecent = !text && recent.length > 0;
  const count = showRecent ? recent.length : rows.length;
  const active = Math.min(activeIndex, Math.max(0, count - 1));
  const activeRow = text ? rows[active] : undefined;

  useEffect(() => {
    document.getElementById(`global-search-opt-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, rows, showRecent]);

  const trapTab = useDialogA11y(open, dialogRef, () => inputRef.current);

  const toggleSource = useCallback((id: string | null) => {
    setFilter((cur) =>
      id === null ? [] : cur.includes(id) ? cur.filter((s) => s !== id) : [...cur, id]
    );
    setActiveIndex(0);
    inputRef.current?.focus();
  }, []);

  if (!open) return null;

  const runRow = (row: Row | undefined) => {
    if (!row) return;
    saveRecent(text);
    if (row.kind === 'command') {
      onClose();
      // After close so focus is restored first and a command that opens a dialog can take it over
      setTimeout(row.command.run, 0);
      return;
    }
    const { hit } = row;
    if (hit.ref.kind === 'session' && hit.ref.attachId) {
      onClose();
      onOpenSession(hit.ref.attachId);
      return;
    }
    // Nothing to open yet for transcripts, memories, files: hand the text over instead
    navigator.clipboard?.writeText(hit.preview).then(
      () => setNotice(`Copied “${hit.title}” to the clipboard`),
      () => setNotice('Copy failed: select the text in the preview instead')
    );
  };

  const pickRecent = (q: string) => {
    setQuery(q);
    setActiveIndex(0);
    inputRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    trapTab(e);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (count === 0) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((active + step + count) % count);
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (showRecent) pickRecent(recent[active]);
      else runRow(activeRow);
    }
  };

  const listId = showRecent ? 'global-search-recent' : 'global-search-list';
  const hasList = showRecent || rows.length > 0;
  const sourceNames = sources.length
    ? sources.map((s) => s.label).join(', ')
    : 'sessions, agents, transcripts, cockpit, history, memories and agent files';

  const renderRow = (row: Row, i: number) => {
    const isActive = i === active;
    const key = row.kind === 'hit' ? row.hit.id : `cmd:${row.command.id}`;
    return (
      <li
        key={key}
        id={`global-search-opt-${i}`}
        role="option"
        aria-selected={isActive}
        onMouseMove={() => !isActive && setActiveIndex(i)}
        onClick={() => runRow(row)}
        className={`mx-1 px-3 py-2 rounded-md flex flex-col gap-0.5 text-sm cursor-pointer ${
          isActive ? 'bg-blue-500/30 text-white' : 'text-gray-100'
        }`}
      >
        {row.kind === 'hit' ? (
          <>
            <span className="truncate">
              <HighlightedTitle title={row.hit.title} indices={row.hit.titleHits} />
            </span>
            <span className={`text-xs truncate ${isActive ? 'text-gray-50' : 'text-gray-300'}`}>
              {row.hit.context}
            </span>
            {row.hit.snippet && row.hit.snippet !== row.hit.title && (
              <span className={`text-xs truncate ${isActive ? 'text-gray-100' : 'text-gray-400'}`}>
                {row.hit.snippet}
              </span>
            )}
          </>
        ) : (
          <span className="flex items-center gap-3">
            <span className="truncate">
              <HighlightedTitle title={row.command.title} indices={row.indices} />
            </span>
            <span className="ml-auto flex items-center gap-2 shrink-0">
              <span className={`text-xs ${isActive ? 'text-gray-50' : 'text-gray-300'}`}>
                {row.command.group}
              </span>
              {row.command.shortcut && (
                <kbd className="px-1.5 py-0.5 rounded bg-gray-700 text-[11px] font-mono text-gray-100">
                  {row.command.shortcut}
                </kbd>
              )}
            </span>
          </span>
        )}
      </li>
    );
  };

  const chipClass = (on: boolean) =>
    `px-2 py-0.5 rounded-full border text-xs whitespace-nowrap focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-400 ${
      on
        ? 'bg-blue-500/30 border-blue-400 text-white'
        : 'border-gray-600 text-gray-200 hover:bg-gray-700'
    }`;

  const liveText =
    status === 'error'
      ? `Search failed: ${error}`
      : showRecent
        ? `${recent.length} recent searches`
        : text && status === 'done'
          ? rows.length === 0
            ? `No matches for ${text}`
            : `${rows.length} results`
          : '';

  return (
    <div
      className="fixed inset-0 z-[100] bg-gray-950/70 flex items-start justify-center px-4 pt-[12vh]"
      onMouseDown={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Search everywhere"
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onMouseDown={(e) => e.stopPropagation()}
        className="w-full max-w-[960px] bg-gray-800 border border-gray-600 rounded-xl shadow-2xl flex flex-col h-[70vh]"
      >
        <div className="flex items-center gap-2 px-3 border-b border-gray-700">
          <Search size={15} className="text-gray-400 shrink-0" aria-hidden />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
              setNotice('');
            }}
            role="combobox"
            aria-expanded={hasList}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={hasList ? `global-search-opt-${active}` : undefined}
            aria-label="Search everywhere"
            placeholder="Search sessions, transcripts, memories, history, commands…"
            className="flex-1 bg-transparent py-3 text-sm text-gray-50 placeholder-gray-400 outline-none"
            spellCheck={false}
            autoComplete="off"
          />
          {status === 'loading' && (
            <span className="text-xs text-gray-300 shrink-0" aria-hidden>
              Searching…
            </span>
          )}
        </div>
        {sources.length > 0 && (
          <div
            className="flex items-center gap-1.5 px-3 py-2 border-b border-gray-700 overflow-x-auto"
            role="toolbar"
            aria-label="Filter by source"
          >
            <button
              type="button"
              aria-pressed={filter.length === 0}
              onClick={() => toggleSource(null)}
              className={chipClass(filter.length === 0)}
            >
              All
            </button>
            {sources.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-pressed={filter.includes(s.id)}
                onClick={() => toggleSource(s.id)}
                className={chipClass(filter.includes(s.id))}
              >
                {s.label} <span className="text-gray-400">{s.docs}</span>
              </button>
            ))}
          </div>
        )}
        <div className="flex flex-1 min-h-0">
          <div className="flex-1 min-w-0 overflow-y-auto py-1">
            {showRecent && (
              <ul id={listId} role="listbox" aria-label="Recent searches">
                <li
                  className="px-4 pt-2 pb-1 text-[11px] uppercase tracking-wide text-gray-400"
                  aria-hidden
                >
                  Recent searches
                </li>
                {recent.map((q, i) => (
                  <li
                    key={q}
                    id={`global-search-opt-${i}`}
                    role="option"
                    aria-selected={i === active}
                    onMouseMove={() => i !== active && setActiveIndex(i)}
                    onClick={() => pickRecent(q)}
                    className={`mx-1 px-3 py-2 rounded-md flex items-center gap-2 text-sm cursor-pointer ${
                      i === active ? 'bg-blue-500/30 text-white' : 'text-gray-100'
                    }`}
                  >
                    <History size={13} className="text-gray-400 shrink-0" aria-hidden />
                    <span className="truncate">{q}</span>
                  </li>
                ))}
              </ul>
            )}
            {!text && !showRecent && (
              <p className="px-4 py-6 text-sm text-gray-300">
                Type to search {sourceNames} and commands. Matching is fuzzy: “rvw flow” finds
                “review flow”.
              </p>
            )}
            {text && rows.length > 0 && (
              <div id={listId} role="listbox" aria-label="Results">
                {groups.map((g) => (
                  <div key={g.id} role="group" aria-label={g.label} className="pb-1">
                    <div
                      className="px-4 pt-2 pb-1 text-[11px] uppercase tracking-wide text-gray-400"
                      aria-hidden
                    >
                      {g.label}
                    </div>
                    <ul role="presentation">
                      {g.rows.map(({ row, index }) => renderRow(row, index))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
            {text && status === 'error' && (
              <div
                role="alert"
                className="px-4 py-6 text-sm text-red-300 flex flex-col gap-2 items-start"
              >
                <span>Search failed: {error}</span>
                <button
                  type="button"
                  onClick={() => {
                    setRetry((n) => n + 1);
                    // the alert (and this button) unmounts on retry; keep focus in the dialog for Esc/arrows
                    inputRef.current?.focus();
                  }}
                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded border border-gray-600 text-gray-100 hover:bg-gray-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-400"
                >
                  <RotateCw size={13} aria-hidden /> Retry
                </button>
              </div>
            )}
            {text && status === 'done' && rows.length === 0 && (
              <p className="px-4 py-6 text-sm text-gray-300">
                No matches for “{text}”
                {filter.length > 0
                  ? ' in the selected sources. Clear the filter to widen the search.'
                  : ''}
              </p>
            )}
            {text && status === 'loading' && rows.length === 0 && (
              <p className="px-4 py-6 text-sm text-gray-300">Searching…</p>
            )}
          </div>
          <aside
            role="region"
            aria-label="Preview"
            className="hidden md:flex w-[42%] shrink-0 flex-col border-l border-gray-700 min-h-0"
          >
            {activeRow?.kind === 'hit' ? (
              <>
                <div className="px-4 py-3 border-b border-gray-700">
                  <div className="text-sm text-gray-50 break-words">{activeRow.hit.title}</div>
                  <div className="text-xs text-gray-300 mt-0.5">
                    {activeRow.hit.context}
                    {activeRow.hit.ts ? ` · ${formatDate(activeRow.hit.ts)}` : ''}
                  </div>
                </div>
                <pre className="flex-1 overflow-auto px-4 py-3 text-xs text-gray-200 whitespace-pre-wrap break-words font-mono">
                  {activeRow.hit.preview}
                </pre>
              </>
            ) : activeRow?.kind === 'command' ? (
              <div className="px-4 py-3 text-sm text-gray-200">
                Command · {activeRow.command.group}. Enter runs it.
              </div>
            ) : (
              <div className="px-4 py-3 text-sm text-gray-400">Nothing selected</div>
            )}
          </aside>
        </div>
        <div className="px-3 py-2 border-t border-gray-700 text-[11px] text-gray-300 flex gap-4">
          <span>↑↓ navigate</span>
          <span>Enter open · copy</span>
          <span>Esc close</span>
          {notice && <span className="ml-auto text-gray-100">{notice}</span>}
        </div>
        <div className="sr-only" role="status" aria-live="polite">
          {notice || liveText}
        </div>
      </div>
    </div>
  );
};
