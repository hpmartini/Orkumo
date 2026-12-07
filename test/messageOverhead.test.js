import { describe, it, expect, vi } from 'vitest';
import { createAgentMailbox } from '../server/services/agentMailbox.js';
import { createPaneMessageHandler, createReplyHandler } from '../server/services/agentMessages.js';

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

const head = '[from agent w1 "worker" via orkumo send]\n\n';

const paneSetup = (submitResult = { id: 'q1', delivered: true, queued: false }) => {
  const mailbox = createAgentMailbox({ file: null });
  const queue = { submit: vi.fn(async () => submitResult) };
  const handler = createPaneMessageHandler({
    queue,
    paneHasPty: () => true,
    mailbox,
    describeSender: async () => ({ name: 'worker', status: 'done' }),
  });
  const send = async (body) => {
    const res = fakeRes();
    await handler({ params: { paneId: 'p1' }, body }, res);
    return res;
  };
  return { mailbox, queue, send };
};

describe('AC-3 an --info message that needs action still wakes', () => {
  it.each([
    ['BLOCKIERT: Zugang fehlt'],
    ['ABBRUCH: Hape stoppt den Lauf'],
    ['Stand.\nAC-2 blockiert: wartet auf Hape'],
    ['PR #12 grün. Merge ok?'],
    ['ENTSCHEIDUNG: A oder B'],
    ['AUFTRAG: PR #12 mergen'],
    ['Abbruch: Hape stoppt'],
  ])('%s', async (text) => {
    const { mailbox, queue, send } = paneSetup();
    const res = await send({ text: head + text, source: 'cli', from: 'w1', level: 'info' });
    expect(queue.submit).toHaveBeenCalledTimes(1);
    expect(res.body).toMatchObject({ delivered: true, escalated: 'needs-action' });
    expect(mailbox.list()).toHaveLength(0);
  });

  it.each([
    ['fertig: PR #12 gemergt, CI grün'],
    ['Zwischenstand: AC-1 erledigt, AC-2 läuft'],
    ['Übernommen, danke.'],
    ['Entscheidung: B gewählt (Annahme: kein Hape-Wort nötig)'],
    ['Link https://example.com/a?b=1 steht'],
  ])('a status note stays in the mailbox: %s', async (text) => {
    const { mailbox, queue, send } = paneSetup();
    const res = await send({ text: head + text, source: 'cli', from: 'w1', level: 'info' });
    expect(queue.submit).not.toHaveBeenCalled();
    expect(res.body).toMatchObject({ kept: 'mailbox' });
    expect(mailbox.list()).toHaveLength(1);
  });
});

describe('AC-4 the next waking message carries the unread info notes as one list', () => {
  it('appends a compact digest once, with id, sender, status and one line', async () => {
    const { mailbox, queue, send } = paneSetup();
    const a = (
      await send({
        text: head + 'A fertig: PR #1 gemergt',
        source: 'cli',
        from: 'w1',
        level: 'info',
      })
    ).body;
    const b = (
      await send({ text: head + 'B Zwischenstand: 2/5', source: 'cli', from: 'w2', level: 'info' })
    ).body;
    mailbox.add({ to: { id: 'other', key: 'pane:other' }, text: 'not for p1' });

    await send({ text: 'Neuer Auftrag: X', source: 'cli', from: 'o1' });
    const typed = queue.submit.mock.calls[0][1];
    expect(typed.startsWith('Neuer Auftrag: X')).toBe(true);
    expect(typed).toContain('2 info notes');
    expect(typed).toContain(`- ${a.id} · w1 worker · done · A fertig: PR #1 gemergt`);
    expect(typed).toContain(`- ${b.id} · w2 worker · done · B Zwischenstand: 2/5`);
    expect(typed).not.toContain('not for p1');
    // each note costs one line, never its whole text
    expect(typed.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(2);

    await send({ text: 'Noch was', source: 'cli', from: 'o1' });
    expect(queue.submit.mock.calls[1][1]).toBe('Noch was');
  });

  it('no digest in a dialog answer or a slash command, and the notes stay for later', async () => {
    const { queue, send } = paneSetup();
    await send({ text: head + 'C fertig', source: 'cli', from: 'w1', level: 'info' });
    await send({ text: '1', source: 'answer' });
    await send({ text: '/compact', source: 'ui' });
    expect(queue.submit.mock.calls.map((c) => c[1])).toEqual(['1', '/compact']);
    await send({ text: 'weiter', source: 'ui' });
    expect(queue.submit.mock.calls[2][1]).toContain('1 info note');
  });

  it('a dropped message does not use up the notes', async () => {
    const { mailbox, queue, send } = paneSetup({ delivered: false, queued: false, reason: 'x' });
    await send({ text: head + 'D fertig', source: 'cli', from: 'w1', level: 'info' });
    await send({ text: 'weiter', source: 'cli' });
    expect(queue.submit).toHaveBeenCalledTimes(1);
    expect(mailbox.list({ to: 'p1', undigested: true })).toHaveLength(1);
  });

  it('works on the reply route too', async () => {
    const mailbox = createAgentMailbox({ file: null });
    const queue = { submit: vi.fn(async () => ({ id: 'q', delivered: false, queued: true })) };
    const handler = createReplyHandler({
      queue,
      liveJob: async () => ({ id: 'j1' }),
      replySession: vi.fn(),
      sendError: vi.fn(),
      mailbox,
    });
    const call = async (body) => handler({ params: { id: 'j1' }, body }, fakeRes());
    await call({ text: head + 'E fertig', source: 'cli', level: 'info', from: 'w1' });
    await call({ text: 'Auftrag', source: 'cli' });
    expect(queue.submit.mock.calls[0][1]).toContain('1 info note');
  });
});

describe('AC-2 the seeded orchestrator files tell agents to send status with --info', () => {
  it('AGENTS.md and the orkumo skill name --info for status and markers for action', async () => {
    const fs = await import('fs');
    const os = await import('os');
    const path = await import('path');
    const { ensureOrchestratorWorkspace, SKILL_NAME } =
      await import('../server/services/orchestratorService.js');
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-info-'));
    try {
      const { dir } = ensureOrchestratorWorkspace({ apiUrl: 'http://127.0.0.1:1/api', dataDir });
      for (const file of ['AGENTS.md', `.claude/skills/${SKILL_NAME}/SKILL.md`]) {
        const text = fs.readFileSync(path.join(dir, file), 'utf8');
        expect(text, file).toContain('orkumo send --info');
        for (const mark of ['BLOCKIERT:', 'ENTSCHEIDUNG:', 'FRAGE:'])
          expect(text, file).toContain(mark);
      }
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('an --info note to a worker is delivered, not kept (APPOR 07.12.: THRD never saw it)', () => {
  const setup = (orchestrators) => {
    const mailbox = createAgentMailbox({ file: null });
    const queue = { submit: vi.fn(async () => ({ id: 'q', delivered: false, queued: true })) };
    const handler = createPaneMessageHandler({
      queue,
      paneHasPty: () => true,
      mailbox,
      isOrchestrator: (id) => orchestrators.includes(id),
    });
    const send = async (body) => {
      const res = fakeRes();
      await handler({ params: { paneId: 'p1' }, body }, res);
      return res;
    };
    return { mailbox, queue, send };
  };

  it('a worker gets it with its next turn', async () => {
    const { mailbox, queue, send } = setup(['other']);
    const res = await send({ text: 'Zwischenstand: CI läuft', source: 'cli', level: 'info' });
    expect(queue.submit).toHaveBeenCalledTimes(1);
    expect(res.body).toMatchObject({ queued: true, escalated: 'not-orchestrator' });
    expect(mailbox.list()).toHaveLength(0);
  });

  it('an orchestrator keeps it in the mailbox', async () => {
    const { mailbox, queue, send } = setup(['p1']);
    await send({ text: 'Zwischenstand: CI läuft', source: 'cli', level: 'info' });
    expect(queue.submit).not.toHaveBeenCalled();
    expect(mailbox.list()).toHaveLength(1);
  });
});
