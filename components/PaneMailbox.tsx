import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  Inbox,
  Keyboard,
  MailOpen,
  Mail,
  RotateCw,
  Search,
  X,
} from 'lucide-react';
import {
  ChatFileContext,
  ChatMarkdown,
} from '@hpmartini/agents-ui/components/AgentsView/Chat/ChatMarkdown';
import type { MailSummary } from '../services/agentsApi';
import { queueSource, type MailChange, type MailSource } from '../services/mailSource';
import {
  DEFAULT_PREFS,
  RANGES,
  facets,
  facetValues,
  groupMail,
  linkPaths,
  visibleMail,
  type GroupBy,
  type InboxPrefs,
  type Range,
  type ReadFilter,
  type SortBy,
} from '../utils/inbox';

/** How often the panes ask for new info messages; they wake nobody, a short delay is fine */
const POLL_MS = 5000;
const PREFS_KEY = 'orkumo.inbox.prefs';
const FOCUS = 'focus-visible:outline focus-visible:outline-1 focus-visible:outline-blue-400';

interface PaneArg {
  paneId: string;
  session: { id: string };
  /** The header is narrow (agents-ui >= 0.4.72): icon and count only */
  compact?: boolean;
}

/** The metadata of a message, one field each; what is not known says so (no invented values) */
export function mailMeta(m: MailSummary): string[] {
  const from = m.from ? [m.from.name, m.from.id].filter(Boolean).join(' · ') : '';
  return [
    m.id,
    `from ${from || 'unknown'}`,
    m.status ? `status ${m.status}` : 'status unknown',
    m.createdAt ? new Date(m.createdAt).toLocaleString() : 'time unknown',
    Number.isFinite(m.durationMs)
      ? `${Math.round((m.durationMs as number) / 60000)} min`
      : 'duration unknown',
    Number.isFinite(m.tokens)
      ? `${(m.tokens as number).toLocaleString('en-US')} tokens`
      : 'tokens unknown',
  ];
}

const forPane = (messages: MailSummary[], p: PaneArg) =>
  messages.filter((m) => m.to?.id === p.paneId || m.to?.id === p.session.id);

const ago = new Intl.RelativeTimeFormat('en', { numeric: 'auto', style: 'short' });
/** "5 min ago", "yesterday"; the full time is in the title */
function relativeTime(iso: string | null, now: number): string {
  if (!iso) return 'time unknown';
  const s = Math.round((Date.parse(iso) - now) / 1000);
  const abs = Math.abs(s);
  if (abs < 60) return 'just now';
  if (abs < 3600) return ago.format(Math.round(s / 60), 'minute');
  if (abs < 86_400) return ago.format(Math.round(s / 3600), 'hour');
  return ago.format(Math.round(s / 86_400), 'day');
}

function readPrefs(): InboxPrefs {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null');
    if (!saved || typeof saved !== 'object') return DEFAULT_PREFS;
    const s = saved as Record<string, unknown>;
    // a value from an older or broken save falls back to its default instead of breaking the view
    const pick = <T extends string>(v: unknown, ok: readonly T[], d: T): T =>
      ok.includes(v as T) ? (v as T) : d;
    return {
      read: pick(s.read, ['all', 'unread', 'read'], DEFAULT_PREFS.read),
      type: typeof s.type === 'string' ? s.type : DEFAULT_PREFS.type,
      agent: typeof s.agent === 'string' ? s.agent : DEFAULT_PREFS.agent,
      range: pick(s.range, Object.keys(RANGES) as Range[], DEFAULT_PREFS.range),
      group: pick(s.group, ['none', 'topic', 'agent', 'type'], DEFAULT_PREFS.group),
      sort: pick(s.sort, ['newest', 'oldest', 'unread'], DEFAULT_PREFS.sort),
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

const SHORTCUTS: [string, string][] = [
  ['j / ↓', 'Next message'],
  ['k / ↑', 'Previous message'],
  ['Enter', 'Open or close the message'],
  ['e', 'Archive (in the archive: restore)'],
  ['u', 'Mark read / unread'],
  ['x', 'Select for a bulk action'],
  ['/', 'Search'],
  ['?', 'This help'],
  ['Esc', 'Close help, clear the selection, then back to the agent'],
];

/** A compact labelled select of the filter row */
function Picker<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
}) {
  return (
    <label className="flex items-center gap-1 text-gray-400">
      {label}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        className={`rounded border border-gray-700 bg-gray-900 px-1 py-0.5 text-gray-100 ${FOCUS}`}
      >
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

interface ViewProps {
  messages: MailSummary[];
  failed: string | null;
  onClose: () => void;
  onRetry: () => void;
  onChange: (ids: string[], change: MailChange) => void;
  source: MailSource;
}

function MailboxView({ messages, failed, onClose, onRetry, onChange, source }: ViewProps) {
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [prefs, setPrefs] = useState<InboxPrefs>(readPrefs);
  const [archived, setArchived] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Set<string> | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [texts, setTexts] = useState<Record<string, { text?: string; error?: string }>>({});
  const [loadingText, setLoadingText] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  const [now, setNow] = useState(Date.now);

  useEffect(() => root.current?.focus(), []);
  useEffect(() => setNow(Date.now()), [messages]);
  useEffect(() => localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)), [prefs]);
  const setPref = <K extends keyof InboxPrefs>(key: K, value: InboxPrefs[K]) =>
    setPrefs((p) => ({ ...p, [key]: value }));

  // the full-text search runs on the server (the list carries only a preview)
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setHits(null);
      setSearchError(null);
      setSearching(false);
      return;
    }
    let live = true;
    setSearching(true);
    const timer = setTimeout(() => {
      source
        .list(q)
        .then((found) => {
          if (!live) return;
          setHits(new Set(found.map((m) => m.id)));
          setSearchError(null);
        })
        .catch((err: Error) => live && setSearchError(`Search failed: ${err.message}`))
        .finally(() => live && setSearching(false));
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, source, messages.length]);

  const shown = useMemo(
    () => visibleMail(messages, prefs, { archived, hits, now }),
    [messages, prefs, archived, hits, now]
  );
  const groups = useMemo(() => groupMail(shown, prefs.group), [shown, prefs.group]);
  const order = useMemo(
    () => groups.flatMap((g) => (collapsed.has(g.key) ? [] : g.messages)),
    [groups, collapsed]
  );
  const counts = useMemo(
    () => ({
      inbox: messages.filter((m) => !m.archivedAt).length,
      archive: messages.filter((m) => m.archivedAt).length,
    }),
    [messages]
  );
  const types = useMemo(() => facetValues(messages, 'type'), [messages]);
  const agents = useMemo(() => facetValues(messages, 'agent'), [messages]);
  const filtered =
    !!query.trim() ||
    prefs.read !== 'all' ||
    !!prefs.type ||
    !!prefs.agent ||
    prefs.range !== 'any';

  const active = cursor && order.some((m) => m.id === cursor) ? cursor : (order[0]?.id ?? null);
  useEffect(() => {
    if (!active) return;
    Array.from(root.current?.querySelectorAll<HTMLElement>('[data-mail-id]') ?? [])
      .find((el) => el.dataset.mailId === active)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  const toggleOpen = useCallback(
    (m: MailSummary) => {
      setCursor(m.id);
      if (texts[m.id]?.text !== undefined) {
        setTexts(({ [m.id]: _gone, ...rest }) => rest);
        return;
      }
      setLoadingText(m.id);
      source
        .read(m.id)
        .then((full) => {
          setTexts((t) => ({ ...t, [m.id]: { text: full.text } }));
          if (!m.readAt) onChange([m.id], { read: true });
        })
        .catch((err: Error) =>
          setTexts((t) => ({
            ...t,
            [m.id]: { error: `Could not load the message: ${err.message}` },
          }))
        )
        .finally(() => setLoadingText(null));
    },
    [texts, onChange, source]
  );

  /** The messages an action applies to: the selection, else the message under the cursor */
  const targets = (): MailSummary[] =>
    selected.size
      ? messages.filter((m) => selected.has(m.id))
      : messages.filter((m) => m.id === active);

  const act = (change: MailChange, list = targets()) => {
    if (!list.length) return;
    if (change.archived !== undefined && list.some((m) => m.id === active)) {
      // the cursor moves on to the next message instead of jumping to the top
      const at = order.findIndex((m) => m.id === active);
      const next = order.slice(at + 1).find((m) => !list.includes(m)) ?? order[at - 1];
      setCursor(next?.id ?? null);
    }
    onChange(
      list.map((m) => m.id),
      change
    );
    if (change.archived !== undefined) {
      setSelected(new Set());
      // the focused row leaves the list; keep the keys in the inbox instead of losing them to <body>
      root.current?.focus();
    }
  };

  const toggleRead = (list = targets()) => act({ read: list.some((m) => !m.readAt) }, list);

  const move = (step: number) => {
    const at = order.findIndex((m) => m.id === active);
    const next = order[Math.min(order.length - 1, Math.max(0, at + step))];
    if (next) setCursor(next.id);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement;
    // a ticked checkbox keeps the inbox keys; text fields and selects keep theirs
    const typing =
      ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName) &&
      (target as HTMLInputElement).type !== 'checkbox';
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (help) return setHelp(false);
      if (typing) return root.current?.focus();
      if (selected.size) return setSelected(new Set());
      return onClose();
    }
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
    const current = order.find((m) => m.id === active);
    const keys: Record<string, () => void> = {
      j: () => move(1),
      ArrowDown: () => move(1),
      k: () => move(-1),
      ArrowUp: () => move(-1),
      Enter: () => current && toggleOpen(current),
      e: () => act({ archived: !archived }),
      u: () => toggleRead(),
      x: () =>
        current &&
        setSelected((s) => {
          const next = new Set(s);
          if (!next.delete(current.id)) next.add(current.id);
          return next;
        }),
      '/': () => search.current?.focus(),
      '?': () => setHelp((h) => !h),
    };
    // A focused button or link (row, Retry, a path) keeps Enter for its own click
    const run = e.key === 'Enter' && target.closest('button, a') ? undefined : keys[e.key];
    if (!run) return;
    e.preventDefault();
    e.stopPropagation();
    run();
  };

  // AgentsView's rail listens on document (capture) and would also act on ?, Enter and the
  // arrows typed here (its help, its selection); window capture runs first and keeps them here.
  const keyHandler = useRef(onKeyDown);
  keyHandler.current = onKeyDown;
  useEffect(() => {
    const shield = (e: KeyboardEvent) => {
      if (e.target instanceof Node && root.current?.contains(e.target)) keyHandler.current(e);
    };
    window.addEventListener('keydown', shield, true);
    return () => window.removeEventListener('keydown', shield, true);
  }, []);

  const allSelected = order.length > 0 && order.every((m) => selected.has(m.id));
  const tab = (isArchive: boolean, label: string, n: number) => (
    <button
      type="button"
      aria-pressed={archived === isArchive}
      onClick={() => {
        setArchived(isArchive);
        setSelected(new Set());
      }}
      className={`px-2 py-0.5 ${FOCUS} ${
        archived === isArchive ? 'bg-blue-500/20 text-white' : 'text-gray-300 hover:bg-white/5'
      }`}
    >
      {label} <span className="tabular-nums text-gray-400">{n}</span>
    </button>
  );

  return (
    <div
      ref={root}
      tabIndex={-1}
      aria-label="Inbox"
      className="relative flex-1 min-h-0 flex flex-col outline-none text-sm"
    >
      <div className="flex flex-col gap-1.5 border-b border-gray-700 px-3 py-2 text-xs">
        <div className="flex items-center gap-2">
          <label className="relative flex-1 min-w-0">
            <Search
              size={12}
              aria-hidden="true"
              className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400"
            />
            <input
              ref={search}
              type="search"
              value={query}
              aria-label="Search all messages"
              placeholder="Search the whole text and sender  ( / )"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === 'ArrowDown') {
                  e.preventDefault();
                  root.current?.focus();
                }
              }}
              className={`w-full rounded border border-gray-700 bg-gray-900 py-1 pl-6 pr-2 text-gray-100 placeholder:text-gray-500 ${FOCUS}`}
            />
          </label>
          <div
            className="flex shrink-0 overflow-hidden rounded border border-gray-700"
            role="group"
          >
            {tab(false, 'Inbox', counts.inbox)}
            {tab(true, 'Archive', counts.archive)}
          </div>
          <button
            type="button"
            aria-pressed={help}
            title="Keyboard shortcuts (?)"
            aria-label="Keyboard shortcuts"
            onClick={() => setHelp((h) => !h)}
            className={`shrink-0 rounded border border-gray-700 p-1 text-gray-300 hover:bg-white/5 ${FOCUS}`}
          >
            <Keyboard size={13} aria-hidden="true" />
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Picker<ReadFilter>
            label="Show"
            value={prefs.read}
            onChange={(v) => setPref('read', v)}
            options={[
              ['all', 'All'],
              ['unread', 'Unread'],
              ['read', 'Read'],
            ]}
          />
          <Picker
            label="Type"
            value={prefs.type}
            onChange={(v) => setPref('type', v)}
            options={[['', 'Any'], ...types.map((t): [string, string] => [t, t])]}
          />
          <Picker
            label="Agent"
            value={prefs.agent}
            onChange={(v) => setPref('agent', v)}
            options={[['', 'Any'], ...agents.map((a): [string, string] => [a, a])]}
          />
          <Picker<Range>
            label="Time"
            value={prefs.range}
            onChange={(v) => setPref('range', v)}
            options={Object.entries(RANGES).map(([k, r]): [Range, string] => [k as Range, r.label])}
          />
          <Picker<GroupBy>
            label="Group"
            value={prefs.group}
            onChange={(v) => setPref('group', v)}
            options={[
              ['topic', 'Topic'],
              ['agent', 'Agent'],
              ['type', 'Type'],
              ['none', 'None'],
            ]}
          />
          <Picker<SortBy>
            label="Sort"
            value={prefs.sort}
            onChange={(v) => setPref('sort', v)}
            options={[
              ['newest', 'Newest first'],
              ['oldest', 'Oldest first'],
              ['unread', 'Unread first'],
            ]}
          />
          {filtered && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setPrefs((p) => ({ ...p, read: 'all', type: '', agent: '', range: 'any' }));
              }}
              className={`flex items-center gap-1 text-blue-300 hover:text-blue-200 ${FOCUS}`}
            >
              <X size={11} aria-hidden="true" /> Clear filters
            </button>
          )}
          <span className="ml-auto tabular-nums text-gray-400" aria-live="polite">
            {searching
              ? 'Searching…'
              : `${shown.length} of ${archived ? counts.archive : counts.inbox}`}
          </span>
        </div>
        {(selected.size > 0 || order.length > 0) && (
          <div className="flex items-center gap-2 text-gray-300">
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={allSelected}
                aria-label="Select all shown"
                onChange={() =>
                  setSelected(allSelected ? new Set() : new Set(order.map((m) => m.id)))
                }
                className="accent-blue-500"
              />
              {selected.size ? `${selected.size} selected` : 'Select all'}
            </label>
            {selected.size > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => act({ read: true })}
                  className={`flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-white/5 ${FOCUS}`}
                >
                  <MailOpen size={12} aria-hidden="true" /> Mark read
                </button>
                <button
                  type="button"
                  onClick={() => act({ read: false })}
                  className={`flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-white/5 ${FOCUS}`}
                >
                  <Mail size={12} aria-hidden="true" /> Mark unread
                </button>
                <button
                  type="button"
                  onClick={() => act({ archived: !archived })}
                  className={`flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-white/5 ${FOCUS}`}
                >
                  {archived ? (
                    <ArchiveRestore size={12} aria-hidden="true" />
                  ) : (
                    <Archive size={12} aria-hidden="true" />
                  )}
                  {archived ? 'Restore' : 'Archive'}
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {failed && (
        <div
          role="alert"
          className="flex items-center gap-2 border-b border-red-900/60 bg-red-950/40 px-3 py-1.5 text-xs text-red-200"
        >
          <span className="flex-1">
            {failed} The list below is the last one loaded; trying again every 5 s.
          </span>
          <button
            type="button"
            onClick={onRetry}
            className={`flex items-center gap-1 rounded border border-red-800 px-1.5 py-0.5 hover:bg-red-900/40 ${FOCUS}`}
          >
            <RotateCw size={11} aria-hidden="true" /> Retry
          </button>
        </div>
      )}
      {searchError && (
        <p role="alert" className="border-b border-gray-700 px-3 py-1.5 text-xs text-red-300">
          {searchError}
        </p>
      )}

      <div className="flex-1 min-h-0 overflow-auto">
        {order.length === 0 && groups.every((g) => g.messages.length === 0) ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-gray-400">
            <Inbox size={20} aria-hidden="true" />
            {filtered ? (
              <>
                <p>No message matches the search and filters.</p>
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setPrefs((p) => ({ ...p, read: 'all', type: '', agent: '', range: 'any' }));
                    root.current?.focus();
                  }}
                  className={`text-blue-300 hover:text-blue-200 ${FOCUS}`}
                >
                  Clear filters
                </button>
              </>
            ) : archived ? (
              <p>The archive is empty. Archiving only hides a message; nothing is deleted.</p>
            ) : (
              <p>All caught up: every message is archived. Esc goes back to the agent.</p>
            )}
          </div>
        ) : (
          groups.map((g) => {
            const isCollapsed = collapsed.has(g.key);
            const unread = g.messages.filter((m) => !m.readAt).length;
            return (
              <section key={g.key} aria-label={g.label}>
                {prefs.group !== 'none' && (
                  <button
                    type="button"
                    aria-expanded={!isCollapsed}
                    onClick={() =>
                      setCollapsed((c) => {
                        const next = new Set(c);
                        if (!next.delete(g.key)) next.add(g.key);
                        return next;
                      })
                    }
                    className={`sticky top-0 z-10 flex w-full items-center gap-1.5 border-b border-gray-700/70 bg-gray-800 px-3 py-1 text-left text-xs font-medium text-gray-200 ${FOCUS}`}
                  >
                    {isCollapsed ? (
                      <ChevronRight size={12} aria-hidden="true" />
                    ) : (
                      <ChevronDown size={12} aria-hidden="true" />
                    )}
                    <span className="truncate">{g.label}</span>
                    <span className="tabular-nums text-gray-400">{g.messages.length}</span>
                    {unread > 0 && (
                      <span className="tabular-nums text-blue-300">{unread} unread</span>
                    )}
                  </button>
                )}
                {!isCollapsed && (
                  <ul>
                    {g.messages.map((m) => {
                      const f = facets(m);
                      const open = texts[m.id];
                      const isActive = m.id === active;
                      return (
                        <li
                          key={m.id}
                          data-mail-id={m.id}
                          className={`border-b border-gray-700/70 ${isActive ? 'bg-white/[0.06] ring-1 ring-inset ring-blue-400/60' : ''}`}
                        >
                          <div className="flex items-start gap-2 px-3 py-2">
                            <input
                              type="checkbox"
                              checked={selected.has(m.id)}
                              aria-label={`Select ${m.preview || m.id}`}
                              onChange={() =>
                                setSelected((s) => {
                                  const next = new Set(s);
                                  if (!next.delete(m.id)) next.add(m.id);
                                  return next;
                                })
                              }
                              className="mt-1 accent-blue-500"
                            />
                            <button
                              type="button"
                              aria-expanded={!!open?.text}
                              onClick={() => toggleOpen(m)}
                              className={`min-w-0 flex-1 text-left ${FOCUS}`}
                            >
                              <span className="flex items-center gap-2 text-gray-100">
                                {!m.readAt && (
                                  <span
                                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-blue-400"
                                    aria-label="unread"
                                  />
                                )}
                                {f.type !== 'Info' && (
                                  <span className="shrink-0 rounded border border-gray-600 px-1 text-[10px] uppercase tracking-wide text-gray-300">
                                    {f.type}
                                  </span>
                                )}
                                <span className={`truncate ${m.readAt ? '' : 'font-medium'}`}>
                                  {m.preview || '(empty)'}
                                </span>
                                <span
                                  className="ml-auto shrink-0 text-[11px] tabular-nums text-gray-400"
                                  title={
                                    m.createdAt ? new Date(m.createdAt).toLocaleString() : undefined
                                  }
                                >
                                  {relativeTime(m.createdAt, now)}
                                </span>
                              </span>
                              <span className="mt-0.5 flex flex-wrap gap-x-2 text-[11px] tabular-nums text-gray-400">
                                {mailMeta(m)
                                  .slice(1)
                                  .map((part) => (
                                    <span key={part}>{part}</span>
                                  ))}
                              </span>
                            </button>
                          </div>
                          {loadingText === m.id && (
                            <p className="px-3 pb-2 pl-9 text-xs text-gray-400">Loading message…</p>
                          )}
                          {open?.error && (
                            <p role="alert" className="px-3 pb-2 pl-9 text-xs text-red-300">
                              {open.error}
                            </p>
                          )}
                          {open?.text !== undefined && (
                            <div className="mx-3 mb-2 ml-9 rounded border border-gray-700 bg-black/30 p-3">
                              <ChatFileContext.Provider value={m.from?.cwd || '/'}>
                                <ChatMarkdown text={linkPaths(open.text, !!m.from?.cwd)} />
                              </ChatFileContext.Provider>
                              <div className="mt-2 flex items-center gap-2 border-t border-gray-700/70 pt-2 text-xs text-gray-300">
                                <button
                                  type="button"
                                  onClick={() => toggleRead([m])}
                                  className={`flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-white/5 ${FOCUS}`}
                                >
                                  {m.readAt ? (
                                    <Mail size={12} aria-hidden="true" />
                                  ) : (
                                    <MailOpen size={12} aria-hidden="true" />
                                  )}
                                  {m.readAt ? 'Mark unread' : 'Mark read'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => act({ archived: !archived }, [m])}
                                  className={`flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-white/5 ${FOCUS}`}
                                >
                                  {archived ? (
                                    <ArchiveRestore size={12} aria-hidden="true" />
                                  ) : (
                                    <Archive size={12} aria-hidden="true" />
                                  )}
                                  {archived ? 'Restore' : 'Archive'}
                                </button>
                                <span className="ml-auto font-mono text-[11px] text-gray-500">
                                  {m.id}
                                </span>
                              </div>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })
        )}
      </div>

      {help && (
        <div
          role="dialog"
          aria-label="Keyboard shortcuts"
          className="absolute right-3 top-12 z-20 w-72 rounded-md border border-gray-600 bg-gray-900 p-3 text-xs text-gray-200 shadow-[0_14px_28px_-18px_rgb(0_0_0/0.95)]"
        >
          <p className="mb-2 font-medium">Keyboard shortcuts</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            {SHORTCUTS.map(([key, what]) => (
              <React.Fragment key={key}>
                <dt>
                  <kbd className="rounded border border-gray-600 px-1 font-mono text-[11px]">
                    {key}
                  </kbd>
                </dt>
                <dd className="text-gray-300">{what}</dd>
              </React.Fragment>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}

/**
 * `host.renderPaneActions`/`renderPaneView` for the mailbox (server/services/agentMailbox.js): an
 * agent pane whose agent has info messages gets an "Inbox" button with the unread count; it toggles
 * the pane to the inbox of those messages. Nothing for an agent without messages.
 */
export function usePaneMailbox(source: MailSource = queueSource) {
  const [messages, setMessages] = useState<MailSummary[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const load = useCallback(
    () =>
      source
        .list()
        .then((list) => {
          setMessages(list);
          setFailed(null);
        })
        // the last list stays; the view says it is stale and the next poll tries again
        .catch((err: Error) => setFailed(`Could not refresh the inbox: ${err.message}.`)),
    [source]
  );
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [load]);
  return useMemo(() => {
    const set = (paneId: string, shown: boolean) =>
      setOpen((prev) => ({ ...prev, [paneId]: shown }));
    /** Applied at once, then saved; a refused save reloads the server's state */
    const change = (ids: string[], c: MailChange) => {
      const at = new Date().toISOString();
      setMessages((prev) =>
        prev.map((m) =>
          ids.includes(m.id)
            ? {
                ...m,
                ...(c.read !== undefined && { readAt: c.read ? (m.readAt ?? at) : null }),
                ...(c.archived !== undefined && {
                  archivedAt: c.archived ? (m.archivedAt ?? at) : null,
                }),
              }
            : m
        )
      );
      source.update(ids, c).catch((err: Error) => {
        setFailed(`Could not save the change: ${err.message}.`);
        void load();
      });
    };
    return {
      renderPaneActions: (p: PaneArg) => {
        const mine = forPane(messages, p);
        if (mine.length === 0) return null;
        const inbox = mine.filter((m) => !m.archivedAt);
        const unread = inbox.filter((m) => !m.readAt).length;
        const shown = !!open[p.paneId];
        return (
          <button
            key="mailbox"
            type="button"
            aria-pressed={shown}
            aria-label={`Inbox ${unread} unread of ${inbox.length}`}
            title={shown ? 'Back to the agent (Esc)' : 'Info messages that started no turn'}
            onClick={() => set(p.paneId, !shown)}
            className={`flex items-center gap-1 px-1.5 py-0.5 rounded border shrink-0 ${
              shown
                ? 'border-blue-400/70 bg-blue-500/20 text-white hover:bg-blue-500/30'
                : 'border-gray-600 text-gray-200 hover:border-cursor/60 hover:bg-white/5'
            }`}
          >
            <Inbox size={11} aria-hidden="true" />
            {/* a narrow header (agents-ui compact) keeps the count; the words are in the label */}
            {!p.compact && 'Inbox'}
            <span className="tabular-nums text-gray-300">
              {unread > 0 ? `${unread}/${inbox.length}` : inbox.length}
            </span>
          </button>
        );
      },
      renderPaneView: (p: PaneArg) => {
        const mine = forPane(messages, p);
        if (!open[p.paneId] || mine.length === 0) return null;
        return (
          <MailboxView
            messages={mine}
            failed={failed}
            onClose={() => set(p.paneId, false)}
            onRetry={() => void load()}
            onChange={change}
            source={source}
          />
        );
      },
      closePaneView: (p: PaneArg) => set(p.paneId, false),
    };
  }, [messages, open, failed, load, source]);
}

type PaneHooks<P> = {
  renderPaneActions: (p: P) => React.ReactNode;
  renderPaneView: (p: P) => React.ReactNode;
  closePaneView: (p: P) => void;
};

/** The pane hooks of the module modes with the mailbox added: its button after theirs, its view first */
export function withMailbox<P extends PaneArg>(
  modes: PaneHooks<P>,
  mailbox: ReturnType<typeof usePaneMailbox>
): PaneHooks<P> {
  return {
    renderPaneActions: (p) => (
      <>
        {modes.renderPaneActions(p)}
        {mailbox.renderPaneActions(p)}
      </>
    ),
    renderPaneView: (p) => mailbox.renderPaneView(p) ?? modes.renderPaneView(p),
    closePaneView: (p) => {
      mailbox.closePaneView(p);
      modes.closePaneView(p);
    },
  };
}
