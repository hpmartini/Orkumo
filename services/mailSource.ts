/**
 * Where the inbox (components/PaneMailbox.tsx) reads and saves its messages. Search, filters,
 * groups and links only see `MailSource` and `MailSummary`, so the data behind them can switch:
 * today the Orkumo info queue (`queueSource`), after the decoupling (steps 7/8, worker ENTK) the
 * mw Postfach (SQLite `nachricht`, field `thema`), whose rows `fromPostfach` maps.
 */
import { fetchMailMessage, fetchMailbox, updateMail, type MailSummary } from './agentsApi';

export type MailChange = { read?: boolean; archived?: boolean };

export interface MailSource {
  /** All messages, newest first; `q` searches the whole text and the sender on the source */
  list(q?: string): Promise<MailSummary[]>;
  /** One message with its whole text; reading it marks it read */
  read(id: string): Promise<MailSummary & { text: string }>;
  /** Read/unread, archive/restore; nothing is ever deleted */
  update(ids: string[], change: MailChange): Promise<void>;
}

/** The Orkumo info queue (`orkumo send --info`, server/services/agentMailbox.js) */
export const queueSource: MailSource = {
  list: (q) => fetchMailbox(q).then((r) => r.messages ?? []),
  read: fetchMailMessage,
  update: (ids, change) => updateMail(ids, change).then(() => undefined),
};

/** A row of the mw Postfach (`nachricht`, as `mw postfach read --json` prints it) */
export interface PostfachRow {
  id: number;
  ts: string;
  von: string;
  an: string;
  typ: string;
  thema: string;
  text: string;
  quittiert?: string | null;
  /** proposed to ENTK: the inbox's archive needs a column; read/unread maps to `quittiert` */
  archiviert?: string | null;
}

/** A Postfach row as the inbox shows it: `thema` is the topic, `typ` the type */
export function fromPostfach(row: PostfachRow): MailSummary & { text: string } {
  return {
    id: String(row.id),
    to: { id: row.an },
    from: { id: row.von },
    status: null,
    createdAt: row.ts,
    durationMs: null,
    tokens: null,
    chars: row.text.length,
    preview: row.text.split('\n', 1)[0].slice(0, 200),
    text: row.text,
    readAt: row.quittiert ?? null,
    archivedAt: row.archiviert ?? null,
    topic: row.thema || null,
    type: row.typ || null,
  };
}
