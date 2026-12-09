/**
 * Mailbox: messages for an agent that must not wake it (`orkumo send --info`). They are never
 * typed into the target, so they cost its context nothing and start no turn; Orkumo shows them
 * with their metadata, and the target or a person reads the whole text when it wants to
 * (`orkumo inbox <id>`, the Messages dialog). A message that asks for action goes through the
 * delivery queue as before - Orkumo, not the sender's text, decides by the level the sender sets
 * (docs/konzept-nachrichtenzustellung.md, "Auslöse-Regel").
 *
 * Store: `<data>/agent-mailbox.json`, written atomically (tmp + rename), the newest `max` kept.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const STORE_VERSION = 1;
const PREVIEW_MAX = 160;

const preview = (text) => {
  const line = String(text ?? '')
    .split('\n')
    .map((l) => l.trim())
    // the sender line `orkumo send` puts in front says nothing about the message itself
    .find((l) => l && !/^\[from agent .* via orkumo send\]$/.test(l));
  if (!line) return '';
  return line.length > PREVIEW_MAX ? `${line.slice(0, PREVIEW_MAX - 1)}…` : line;
};

/**
 * @param {object} deps
 * @param {string|null} deps.file where the mailbox is kept (null: memory only)
 * @param {number} [deps.max] how many messages are kept
 */
export function createAgentMailbox({
  file,
  max = 500,
  now = Date.now,
  log = console,
  onChange = () => {},
}) {
  /** newest last */
  let messages = [];

  const persist = () => {
    if (!file) return;
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify({ version: STORE_VERSION, messages }));
      fs.renameSync(tmp, file);
    } catch (err) {
      log.warn?.(`mailbox: cannot write ${file}: ${err.message}`);
    }
  };

  const load = () => {
    if (!file) return;
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data?.version === STORE_VERSION && Array.isArray(data.messages)) {
        messages = data.messages.filter((m) => m && typeof m.id === 'string');
      }
    } catch (err) {
      if (err.code !== 'ENOENT') log.warn?.(`mailbox: cannot read ${file}: ${err.message}`);
    }
  };

  /** The metadata of a message without its text (the list, the context of nobody) */
  const summary = (m) => ({
    id: m.id,
    to: m.to,
    from: m.from,
    status: m.status,
    createdAt: m.createdAt,
    durationMs: m.durationMs,
    tokens: m.tokens,
    chars: m.text.length,
    preview: preview(m.text),
    readAt: m.readAt ?? null,
    archivedAt: m.archivedAt ?? null,
    digestedAt: m.digestedAt ?? null,
  });

  /** Whole text and sender name contain `q` (case-insensitive); a blank query matches all */
  const matches = (m, q) => {
    const needle = q.trim().toLowerCase();
    return !needle || `${m.text}\n${m.from?.name ?? ''}`.toLowerCase().includes(needle);
  };

  /**
   * Keeps a message for `to` without delivering it.
   * @param {{ to: {id: string, name?: string|null, key?: string|null}, text: string,
   *   from?: {id: string|null, name?: string|null}, status?: string|null,
   *   durationMs?: number|null, tokens?: number|null }} message
   */
  const add = ({ to, text, from = null, status = null, durationMs = null, tokens = null }) => {
    const message = {
      id: `m-${now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
      to,
      from,
      status,
      createdAt: new Date(now()).toISOString(),
      durationMs: Number.isFinite(durationMs) ? durationMs : null,
      tokens: Number.isFinite(tokens) ? tokens : null,
      text,
      readAt: null,
    };
    messages.push(message);
    if (messages.length > max) messages = messages.slice(-max);
    persist();
    onChange();
    return summary(message);
  };

  /**
   * The messages for an agent (`to.id` or `to.key`), newest first; all without `to`.
   * `undigested`: not yet listed in a message the agent got (agentMessages.js, digest);
   * `q`: full-text search over the whole text and the sender name
   */
  const list = ({ to = null, unread = false, undigested = false, q = '' } = {}) =>
    messages
      .filter((m) => !to || m.to?.id === to || m.to?.key === to)
      .filter((m) => matches(m, q))
      .filter((m) => !unread || !m.readAt)
      .filter((m) => !undigested || (!m.digestedAt && !m.readAt))
      .slice()
      .reverse()
      .map(summary);

  /** One message with its whole text; null when unknown */
  const get = (id) => {
    const m = messages.find((x) => x.id === id);
    return m ? { ...summary(m), text: m.text } : null;
  };

  const markRead = (id) => {
    const m = messages.find((x) => x.id === id);
    if (!m) return null;
    if (!m.readAt) {
      m.readAt = new Date(now()).toISOString();
      persist();
      onChange();
    }
    return summary(m);
  };

  /**
   * Read/unread and archive for many messages at once (the inbox's triage). Archive only hides:
   * the message and its text stay. Unknown ids are skipped; returns the changed summaries.
   * @param {string[]} ids
   * @param {{ read?: boolean, archived?: boolean }} change
   */
  const update = (ids, { read, archived } = {}) => {
    const at = new Date(now()).toISOString();
    const hit = messages.filter((m) => ids.includes(m.id));
    for (const m of hit) {
      if (read !== undefined) m.readAt = read ? (m.readAt ?? at) : null;
      if (archived !== undefined) m.archivedAt = archived ? (m.archivedAt ?? at) : null;
    }
    if (hit.length) {
      persist();
      onChange();
    }
    return hit.map(summary);
  };

  /** The messages were listed in a message the agent got: no second digest lists them */
  const markDigested = (ids) => {
    const at = new Date(now()).toISOString();
    const hit = messages.filter((m) => ids.includes(m.id) && !m.digestedAt);
    for (const m of hit) m.digestedAt = at;
    if (hit.length) persist();
  };

  load();
  return { add, list, get, markRead, update, markDigested };
}
