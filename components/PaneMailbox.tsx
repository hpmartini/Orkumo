import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Inbox } from 'lucide-react';
import { fetchMailbox, fetchMailMessage, type MailSummary } from '../services/agentsApi';

/** How often the panes ask for new info messages; they wake nobody, a short delay is fine */
const POLL_MS = 5000;

interface PaneArg {
  paneId: string;
  session: { id: string };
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

/** One message: its metadata, a click opens (and marks read) the whole text */
function MailItem({ message, onRead }: { message: MailSummary; onRead: (id: string) => void }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const open = text !== null;
  const toggle = () => {
    if (open) return setText(null);
    setLoading(true);
    setError(null);
    fetchMailMessage(message.id)
      .then((m) => {
        setText(m.text);
        onRead(message.id);
      })
      .catch((err: Error) => setError(`Could not load the message: ${err.message}`))
      .finally(() => setLoading(false));
  };
  return (
    <li className="border-b border-gray-700/70 last:border-b-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="w-full text-left px-3 py-2 hover:bg-white/5 focus-visible:outline focus-visible:outline-1 focus-visible:outline-blue-400"
      >
        <span className="flex items-center gap-2 text-gray-100">
          {!message.readAt && (
            <span className="h-1.5 w-1.5 rounded-full bg-blue-400 shrink-0" aria-label="unread" />
          )}
          <span className="truncate">{message.preview || '(empty)'}</span>
        </span>
        <span className="mt-0.5 flex flex-wrap gap-x-2 text-[11px] text-gray-400 tabular-nums">
          {mailMeta(message).map((part) => (
            <span key={part}>{part}</span>
          ))}
        </span>
      </button>
      {loading && <p className="px-3 pb-2 text-xs text-gray-400">Loading…</p>}
      {error && <p className="px-3 pb-2 text-xs text-red-300">{error}</p>}
      {open && (
        <pre className="mx-3 mb-2 max-h-80 overflow-auto whitespace-pre-wrap rounded border border-gray-700 bg-black/30 p-2 text-xs text-gray-100">
          {text}
        </pre>
      )}
    </li>
  );
}

function MailboxView({
  messages,
  onClose,
  onRead,
}: {
  messages: MailSummary[];
  onClose: () => void;
  onRead: (id: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className="flex-1 min-h-0 flex flex-col outline-none text-sm"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      <p className="px-3 py-2 text-xs text-gray-400 border-b border-gray-700">
        Info messages started no turn and are not in the agent&apos;s context. Esc goes back.
      </p>
      <ul className="flex-1 min-h-0 overflow-auto">
        {messages.map((m) => (
          <MailItem key={m.id} message={m} onRead={onRead} />
        ))}
      </ul>
    </div>
  );
}

/**
 * `host.renderPaneActions`/`renderPaneView` for the mailbox (server/services/agentMailbox.js): an
 * agent pane whose agent has info messages gets an "Inbox" button with the unread count; it toggles
 * the pane to the list of those messages. Nothing for an agent without messages.
 */
export function usePaneMailbox() {
  const [messages, setMessages] = useState<MailSummary[]>([]);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  useEffect(() => {
    let live = true;
    const load = () =>
      fetchMailbox()
        .then((r) => live && setMessages(r.messages ?? []))
        // offline for a moment: the last list stays, the next poll tries again
        .catch(() => {});
    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  return useMemo(() => {
    const set = (paneId: string, shown: boolean) =>
      setOpen((prev) => ({ ...prev, [paneId]: shown }));
    const markRead = (id: string) =>
      setMessages((prev) =>
        prev.map((m) => (m.id === id && !m.readAt ? { ...m, readAt: new Date().toISOString() } : m))
      );
    return {
      renderPaneActions: (p: PaneArg) => {
        const mine = forPane(messages, p);
        if (mine.length === 0) return null;
        const unread = mine.filter((m) => !m.readAt).length;
        const shown = !!open[p.paneId];
        return (
          <button
            key="mailbox"
            type="button"
            aria-pressed={shown}
            aria-label={`Inbox ${unread} unread of ${mine.length}`}
            title={shown ? 'Back to the agent (Esc)' : 'Info messages that started no turn'}
            onClick={() => set(p.paneId, !shown)}
            className={`flex items-center gap-1 px-1.5 py-0.5 rounded border shrink-0 ${
              shown
                ? 'border-blue-400/70 bg-blue-500/20 text-white hover:bg-blue-500/30'
                : 'border-gray-600 text-gray-200 hover:border-cursor/60 hover:bg-white/5'
            }`}
          >
            <Inbox size={11} aria-hidden="true" /> Inbox
            <span className="tabular-nums text-gray-300">
              {unread > 0 ? `${unread}/${mine.length}` : mine.length}
            </span>
          </button>
        );
      },
      renderPaneView: (p: PaneArg) => {
        const mine = forPane(messages, p);
        if (!open[p.paneId] || mine.length === 0) return null;
        return (
          <MailboxView messages={mine} onClose={() => set(p.paneId, false)} onRead={markRead} />
        );
      },
      closePaneView: (p: PaneArg) => set(p.paneId, false),
    };
  }, [messages, open]);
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
