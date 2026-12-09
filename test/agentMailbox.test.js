import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createAgentMailbox } from '../server/services/agentMailbox.js';
import { createPaneMessageHandler, createReplyHandler } from '../server/services/agentMessages.js';
import { formatMailMeta, parseArgs } from '../server/orchestrator/orkumo.mjs';

const tmpFile = () =>
  path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mailbox-')), 'agent-mailbox.json');

const fakeRes = () => {
  const res = { statusCode: 200, body: null };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body) => {
    res.body = body;
    return res;
  };
  return res;
};

describe('agentMailbox', () => {
  it('keeps the whole text, lists metadata only, and survives a restart', () => {
    const file = tmpFile();
    const box = createAgentMailbox({ file });
    const text = '[from agent w1 via orkumo send]\n\nPR #12 ist grün.\n' + 'Details '.repeat(200);
    const kept = box.add({
      to: { id: 'j1', key: 'job:j1' },
      text,
      from: { id: 'w1', name: 'worker' },
      status: 'done',
      durationMs: 120000,
      tokens: 4100,
    });
    expect(kept).toMatchObject({ preview: 'PR #12 ist grün.', status: 'done', readAt: null });
    expect(kept).not.toHaveProperty('text');

    const again = createAgentMailbox({ file });
    expect(again.list({ to: 'job:j1' })).toHaveLength(1);
    expect(again.list({ to: 'job:other' })).toHaveLength(0);
    expect(again.get(kept.id).text).toBe(text);
    again.markRead(kept.id);
    expect(again.list({ unread: true })).toHaveLength(0);
  });

  // AC-5 (inbox-komfort): read/unread and archive for many at once, persisted, nothing deleted
  it('marks many read, unread and archived at once and keeps it across a restart', () => {
    const file = tmpFile();
    const box = createAgentMailbox({ file });
    const ids = ['a', 'b', 'c'].map((t) => box.add({ to: { id: 'p', key: 'pane:p' }, text: t }).id);
    expect(box.update(ids.slice(0, 2), { read: true }).map((m) => !!m.readAt)).toEqual([
      true,
      true,
    ]);
    box.update([ids[0]], { read: false });
    box.update([ids[1], ids[2]], { archived: true });

    const again = createAgentMailbox({ file });
    const byId = Object.fromEntries(again.list().map((m) => [m.id, m]));
    expect(byId[ids[0]]).toMatchObject({ readAt: null, archivedAt: null });
    expect(byId[ids[1]].readAt).toEqual(expect.any(String));
    expect(byId[ids[1]].archivedAt).toEqual(expect.any(String));
    expect(byId[ids[2]].archivedAt).toEqual(expect.any(String));
    // archived is hidden, never deleted: the text is still there, and it comes back
    expect(again.get(ids[2]).text).toBe('c');
    again.update([ids[2]], { archived: false });
    expect(createAgentMailbox({ file }).get(ids[2]).archivedAt).toBeNull();
    expect(again.update(['unknown'], { read: true })).toEqual([]);
  });

  it('finds messages by their whole text and sender, not only by the preview', () => {
    const box = createAgentMailbox({ file: null });
    box.add({ to: { id: 'p' }, text: 'Kopfzeile\n\n' + 'x '.repeat(200) + 'Nadel im Heuhaufen' });
    box.add({ to: { id: 'p' }, text: 'andere', from: { id: 'w9', name: 'THRD: Thread-Panel' } });
    box.add({ to: { id: 'p' }, text: 'dritte' });
    expect(box.list({ q: 'nadel' }).map((m) => m.preview)).toEqual(['Kopfzeile']);
    expect(box.list({ q: 'thread-panel' }).map((m) => m.preview)).toEqual(['andere']);
    expect(box.list({ q: '  ' })).toHaveLength(3);
  });

  it('keeps only the newest messages', () => {
    const box = createAgentMailbox({ file: null, max: 2 });
    for (const n of [1, 2, 3]) box.add({ to: { id: 'a', key: 'job:a' }, text: `n${n}` });
    expect(box.list().map((m) => m.preview)).toEqual(['n3', 'n2']);
  });
});

describe('message routes - level info (AC-4)', () => {
  it('a reply of level info is kept, not submitted to the queue and not typed', async () => {
    const mailbox = createAgentMailbox({ file: null });
    const queue = { submit: vi.fn() };
    const replySession = vi.fn();
    const handler = createReplyHandler({
      queue,
      liveJob: async () => ({ id: 'j1' }),
      replySession,
      sendError: vi.fn(),
      mailbox,
      describeSender: async () => ({ name: 'w', status: 'done', durationMs: 5, tokens: 7 }),
    });
    const res = fakeRes();
    await handler(
      { params: { id: 'j1' }, body: { text: 'nur zur Info', level: 'info', from: 'w1' } },
      res
    );
    expect(res.body).toMatchObject({ delivered: false, queued: false, kept: 'mailbox' });
    expect(queue.submit).not.toHaveBeenCalled();
    expect(replySession).not.toHaveBeenCalled();
    expect(mailbox.get(res.body.id)).toMatchObject({
      text: 'nur zur Info',
      from: { id: 'w1', name: 'w' },
      status: 'done',
      tokens: 7,
    });
  });

  it('a message without level is delivered as before', async () => {
    const mailbox = createAgentMailbox({ file: null });
    const queue = { submit: vi.fn(async () => ({ id: 'q1', delivered: true, queued: false })) };
    const handler = createPaneMessageHandler({ queue, paneHasPty: () => true, mailbox });
    const res = fakeRes();
    await handler({ params: { paneId: 'p1' }, body: { text: 'tu was', source: 'cli' } }, res);
    expect(queue.submit).toHaveBeenCalledTimes(1);
    expect(res.body).toMatchObject({ delivered: true });
    expect(mailbox.list()).toHaveLength(0);
  });
});

describe('orkumo CLI - --info and inbox', () => {
  it('parses send --info and inbox read', () => {
    expect(parseArgs(['send', '--info', 'abc', 'hallo', '--x'])).toMatchObject({
      command: 'send',
      flags: { info: true },
      args: ['abc', 'hallo', '--x'],
    });
    expect(parseArgs(['inbox', 'read', 'm-1'])).toMatchObject({
      command: 'inbox',
      args: ['read', 'm-1'],
    });
  });

  it('names unknown metadata instead of inventing it', () => {
    const line = formatMailMeta({ id: 'm-1', createdAt: '2026-12-05T20:00:00Z', from: null });
    expect(line).toBe(
      'm-1 · from unknown · unknown · 2026-12-05T20:00:00Z · unknown · tokens unknown · unread'
    );
    expect(
      formatMailMeta({ id: 'q', kind: 'queue', state: 'dropped', from: 'proxy', createdAt: 'x' })
    ).toContain('from proxy · dropped');
  });
});
