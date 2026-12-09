/**
 * The inbox's view of the info messages (components/PaneMailbox.tsx): what a message is about
 * (topic, type, agent), the filters, the sort, the groups, and its text with clickable paths.
 * Pure functions, so the view and its tests share them.
 */
import { findFilePaths } from '@hpmartini/agents-ui/utils/fileLinks';
import type { MailSummary } from '../services/agentsApi';

/** mw markers a message may start with; a note without one is plain Info */
const TYPES: Record<string, string> = {
  STATUS: 'Status',
  FERTIG: 'Done',
  AUFTRAG: 'Task',
  ENTSCHEIDUNG: 'Decision',
  BLOCKER: 'Blocker',
  BLOCKIERT: 'Blocker',
  ABBRUCH: 'Abort',
  FRAGE: 'Question',
  INFO: 'Info',
};
export const NO_TOPIC = 'No topic';
export const UNKNOWN_AGENT = 'Unknown sender';

const THREAD_TAG = /^\[Thread:\s*(?:[^\]·]*·\s*)?([^\]]+)\]\s*/;
const MARKER = /^([A-ZÄÖÜ][A-ZÄÖÜ0-9-]{1,15}):\s*/;
/** a worker tag right after a type marker: "STATUS: THRD läuft" belongs to THRD */
const TAG_AFTER_TYPE = /^([A-ZÄÖÜ]{3,8})(?=[\s:])/;

export interface MailFacets {
  topic: string;
  type: string;
  agent: string;
}

/** Topic, type and agent of a message, read in one pass over its first line */
export function facets(m: MailSummary): MailFacets {
  let line = m.preview ?? '';
  let topic: string | null = null;
  let type: string | null = null;
  const thread = THREAD_TAG.exec(line);
  if (thread) {
    topic = thread[1].trim();
    line = line.slice(thread[0].length);
  }
  for (let i = 0; i < 2; i++) {
    const marker = MARKER.exec(line);
    if (!marker) break;
    const word = marker[1];
    if (!type && TYPES[word]) type = TYPES[word];
    else if (!topic) topic = word;
    else break;
    line = line.slice(marker[0].length);
  }
  if (type && !topic) topic = TAG_AFTER_TYPE.exec(line)?.[1] ?? null;
  const name = m.from?.name?.trim() || null;
  if (!topic && name) topic = MARKER.exec(name)?.[1] ?? null;
  return {
    topic: m.topic || topic || NO_TOPIC,
    type: (m.type && (TYPES[m.type.toUpperCase()] ?? m.type)) || type || 'Info',
    agent: name || m.from?.id || UNKNOWN_AGENT,
  };
}

export type ReadFilter = 'all' | 'unread' | 'read';
export type Range = 'any' | 'hour' | 'day' | 'week' | 'month';
export type GroupBy = 'none' | 'topic' | 'agent' | 'type';
export type SortBy = 'newest' | 'oldest' | 'unread';

export interface InboxPrefs {
  read: ReadFilter;
  type: string;
  agent: string;
  range: Range;
  group: GroupBy;
  sort: SortBy;
}
export const DEFAULT_PREFS: InboxPrefs = {
  read: 'all',
  type: '',
  agent: '',
  range: 'any',
  group: 'topic',
  sort: 'newest',
};
export const RANGES: Record<Range, { label: string; ms: number }> = {
  any: { label: 'Any time', ms: Infinity },
  hour: { label: 'Last hour', ms: 3600_000 },
  day: { label: 'Last 24 h', ms: 86_400_000 },
  week: { label: 'Last 7 days', ms: 7 * 86_400_000 },
  month: { label: 'Last 30 days', ms: 30 * 86_400_000 },
};

const time = (m: MailSummary) => (m.createdAt ? Date.parse(m.createdAt) || 0 : 0);

/**
 * The messages the view shows: archived or not, the search hits (`hits`: ids the server found for
 * the query, null without a query), the filters, then sorted
 */
export function visibleMail(
  messages: MailSummary[],
  prefs: InboxPrefs,
  opts: { archived: boolean; hits: Set<string> | null; now: number }
): MailSummary[] {
  const since = opts.now - RANGES[prefs.range].ms;
  const shown = messages.filter((m) => {
    if (!!m.archivedAt !== opts.archived) return false;
    if (opts.hits && !opts.hits.has(m.id)) return false;
    if (prefs.read === 'unread' && m.readAt) return false;
    if (prefs.read === 'read' && !m.readAt) return false;
    if (prefs.range !== 'any' && time(m) < since) return false;
    const f = facets(m);
    if (prefs.type && f.type !== prefs.type) return false;
    if (prefs.agent && f.agent !== prefs.agent) return false;
    return true;
  });
  const newest = (a: MailSummary, b: MailSummary) => time(b) - time(a);
  const by: Record<SortBy, (a: MailSummary, b: MailSummary) => number> = {
    newest,
    oldest: (a, b) => -newest(a, b),
    unread: (a, b) => Number(!!a.readAt) - Number(!!b.readAt) || newest(a, b),
  };
  return shown.sort(by[prefs.sort]);
}

export interface MailGroup {
  key: string;
  label: string;
  messages: MailSummary[];
}

/** Groups in the order of their first message (so the sort decides), one group for 'none' */
export function groupMail(messages: MailSummary[], group: GroupBy): MailGroup[] {
  if (group === 'none') return [{ key: 'all', label: 'All', messages }];
  const groups = new Map<string, MailGroup>();
  for (const m of messages) {
    const label = facets(m)[group];
    const g = groups.get(label) ?? { key: `${group}:${label}`, label, messages: [] };
    g.messages.push(m);
    groups.set(label, g);
  }
  return [...groups.values()];
}

/** The values a filter can take, from the messages themselves (no invented options) */
export const facetValues = (messages: MailSummary[], key: 'type' | 'agent'): string[] =>
  [...new Set(messages.map((m) => facets(m)[key]))].sort((a, b) => a.localeCompare(b));

const ABSOLUTE = /^(~\/|\/)/;
const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]+`|\[[^\]\n]*\]\([^)\n]*\))/;

/**
 * The text with each file path made a Markdown link (also a path that is a whole inline code), so
 * a plain click opens it through the app's file route. Fenced code and existing links stay as
 * they are; relative paths only when there is a directory to resolve them against.
 */
export function linkPaths(text: string, hasCwd: boolean): string {
  const usable = (p: string) => hasCwd || ABSOLUTE.test(p);
  const target = (p: string) => `<${p.replace(/[<>]/g, '')}>`;
  return text
    .split(CODE)
    .map((part, i) => {
      if (i % 2 === 1) {
        const code = /^`([^`\n]+)`$/.exec(part);
        if (!code) return part;
        const [hit] = findFilePaths(code[1]);
        const whole = hit && hit.start === 0 && hit.end === code[1].length;
        return whole && usable(hit.path) ? `[${part}](${target(code[1])})` : part;
      }
      let out = '';
      let at = 0;
      for (const hit of findFilePaths(part)) {
        if (!usable(hit.path)) continue;
        const raw = part.slice(hit.start, hit.end);
        out += `${part.slice(at, hit.start)}[${raw.replace(/([[\]_*])/g, '\\$1')}](${target(raw)})`;
        at = hit.end;
      }
      return out + part.slice(at);
    })
    .join('');
}
