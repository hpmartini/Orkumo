// Inbox-Komfort AC-2/3/4: topic, type and agent of a message, filters, sort, groups, clickable paths
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_PREFS,
  facets,
  facetValues,
  groupMail,
  linkPaths,
  visibleMail,
} from '../utils/inbox';
import type { MailSummary } from '../services/agentsApi';
import { fromPostfach } from '../services/mailSource';

const NOW = Date.parse('2026-12-09T12:00:00Z');
let n = 0;
const mail = (preview: string, extra: Partial<MailSummary> = {}): MailSummary => ({
  id: `m-${++n}`,
  to: { id: 'p' },
  from: { id: 'w1', name: 'APPOR: APP-Orchestrator' },
  status: null,
  createdAt: new Date(NOW - 60_000).toISOString(),
  durationMs: null,
  tokens: null,
  chars: preview.length,
  preview,
  readAt: null,
  archivedAt: null,
  ...extra,
});

describe('facets', () => {
  it('reads topic, type and agent from the first line and the sender', () => {
    expect(facets(mail('APPOR: rc.103 ist raus'))).toEqual({
      topic: 'APPOR',
      type: 'Info',
      agent: 'APPOR: APP-Orchestrator',
    });
    // a type marker first: the worker tag after it is the topic
    expect(facets(mail('STATUS: THRD läuft'))).toMatchObject({ topic: 'THRD', type: 'Status' });
    expect(facets(mail('FERTIG: NOVH PR grün'))).toMatchObject({ topic: 'NOVH', type: 'Done' });
    expect(facets(mail('[Thread: MAGOS home · Logo-Varianten]'))).toMatchObject({
      topic: 'Logo-Varianten',
    });
    // nothing in the text: the sender's tag, else no topic; no sender is said, not invented
    expect(facets(mail('nur Text')).topic).toBe('APPOR');
    expect(facets(mail('nur Text', { from: null }))).toEqual({
      topic: 'No topic',
      type: 'Info',
      agent: 'Unknown sender',
    });
  });
});

describe('visibleMail / groupMail', () => {
  const old = mail('GD: alt', {
    from: { id: 'g', name: 'GD: Grafik' },
    createdAt: new Date(NOW - 3 * 86_400_000).toISOString(),
    readAt: 'x',
  });
  const fresh = mail('STATUS: THRD frisch');
  const archived = mail('APPOR: weg', { archivedAt: 'x' });
  const all = [old, fresh, archived];
  const opts = { archived: false, hits: null, now: NOW };

  it('filters by read state, type, agent, time range, search hits and archive', () => {
    expect(visibleMail(all, DEFAULT_PREFS, opts)).toEqual([fresh, old]);
    expect(visibleMail(all, { ...DEFAULT_PREFS, read: 'unread' }, opts)).toEqual([fresh]);
    expect(visibleMail(all, { ...DEFAULT_PREFS, read: 'read' }, opts)).toEqual([old]);
    expect(visibleMail(all, { ...DEFAULT_PREFS, type: 'Status' }, opts)).toEqual([fresh]);
    expect(visibleMail(all, { ...DEFAULT_PREFS, agent: 'GD: Grafik' }, opts)).toEqual([old]);
    expect(visibleMail(all, { ...DEFAULT_PREFS, range: 'day' }, opts)).toEqual([fresh]);
    expect(visibleMail(all, DEFAULT_PREFS, { ...opts, hits: new Set([old.id]) })).toEqual([old]);
    expect(visibleMail(all, DEFAULT_PREFS, { ...opts, archived: true })).toEqual([archived]);
  });

  it('sorts newest, oldest or unread first', () => {
    expect(visibleMail(all, { ...DEFAULT_PREFS, sort: 'oldest' }, opts)).toEqual([old, fresh]);
    const readNew = mail('APPOR: neu gelesen', {
      readAt: 'x',
      createdAt: new Date(NOW).toISOString(),
    });
    expect(visibleMail([readNew, old, fresh], { ...DEFAULT_PREFS, sort: 'unread' }, opts)[0]).toBe(
      fresh
    );
  });

  it('groups by topic, agent or type in sort order', () => {
    const shown = visibleMail(all, DEFAULT_PREFS, opts);
    expect(groupMail(shown, 'topic').map((g) => [g.label, g.messages.length])).toEqual([
      ['THRD', 1],
      ['GD', 1],
    ]);
    expect(groupMail(shown, 'type').map((g) => g.label)).toEqual(['Status', 'Info']);
    expect(groupMail(shown, 'agent').map((g) => g.label)).toEqual([
      'APPOR: APP-Orchestrator',
      'GD: Grafik',
    ]);
    expect(groupMail(shown, 'none')).toHaveLength(1);
    expect(facetValues(all, 'type')).toEqual(['Info', 'Status']);
  });
});

describe('linkPaths', () => {
  it('links bare and code paths, keeps fences and links, relative ones only with a cwd', () => {
    const text =
      'Bericht: `~/MAGOS/x.md` und docs/a.md, /tmp/b.log:12.\n\n```\n/tmp/in-fence.md\n```\n[l](https://e.x/y.md)';
    const linked = linkPaths(text, false);
    expect(linked).toContain('[`~/MAGOS/x.md`](<~/MAGOS/x.md>)');
    expect(linked).toContain('[/tmp/b.log:12](</tmp/b.log:12>)');
    expect(linked).toContain(' docs/a.md,'); // relative without a cwd: plain text
    expect(linked).toContain('```\n/tmp/in-fence.md\n```');
    expect(linked).toContain('[l](https://e.x/y.md)');
    expect(linkPaths('siehe docs/a.md', true)).toBe('siehe [docs/a.md](<docs/a.md>)');
    expect(linkPaths('https://github.com/x/y/pull/1', false)).toBe('https://github.com/x/y/pull/1');
  });
});

describe('mw Postfach as the source', () => {
  it('groups Postfach rows by thema and types them by typ, text markers do not override', () => {
    const row = (id: number, thema: string, typ: string, text: string) =>
      fromPostfach({ id, ts: '2026-12-09T12:00:00Z', von: 'w1', an: 'o1', typ, thema, text });
    const rows = [
      row(1, 'inbox-komfort', 'STATUS', 'APPOR: läuft'),
      row(2, 'inbox-komfort', 'FERTIG', 'Fertig'),
      row(3, '', 'BLOCKER', 'GD: wartet'),
    ];
    expect(rows.map((m) => facets(m))).toEqual([
      { topic: 'inbox-komfort', type: 'Status', agent: 'w1' },
      { topic: 'inbox-komfort', type: 'Done', agent: 'w1' },
      { topic: 'GD', type: 'Blocker', agent: 'w1' },
    ]);
    expect(groupMail(rows, 'topic').map((g) => [g.label, g.messages.length])).toEqual([
      ['inbox-komfort', 2],
      ['GD', 1],
    ]);
    expect(rows[0]).toMatchObject({
      id: '1',
      to: { id: 'o1' },
      readAt: null,
      preview: 'APPOR: läuft',
    });
  });
});
