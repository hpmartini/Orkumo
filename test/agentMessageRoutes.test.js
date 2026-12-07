/**
 * The routes that hand a message to an agent (server/services/agentMessages.js), mounted without
 * the rest of the server over a real delivery queue: the reply to a background job and the message
 * to a pane. Only the edges are fakes: the probe says what the agent does, `deliver` records what
 * would be typed into it.
 */
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { z } from 'zod';

import {
  AGENT_REPLY_PATH,
  PANE_MESSAGE_PATH,
  createPaneMessageHandler,
  createReplyHandler,
  messageSenderSchema,
  replySource,
  typedTextSchema,
} from '../server/services/agentMessages.js';
import { taggedText } from '../server/services/orchestratorThreads.js';
import { createDeliveryQueue } from '../server/services/deliveryQueue.js';
import {
  openTerminalPty,
  getAllPtySessions,
  killPtySession,
  paneHasAgentPty,
} from '../server/services/ptyService.js';

const TAG = '[Thread: Shop · Login]';
const PEER = '[from agent w1 "worker" via orkumo send]\n\n';
const quiet = { warn() {}, error() {}, log() {} };

const JOB = { kind: 'background', id: 'job1', pid: 4242, state: 'working', waitingFor: null };
const WAITING_JOB = { ...JOB, state: 'blocked', waitingFor: 'permission prompt' };
// what the probe reports: a job that asks keeps its tempo active, so it is busy and in a dialog
const IDLE = { running: true, busy: false, dialog: false, turns: null };
const WORKING = { running: true, busy: true, dialog: false, turns: null };
const DIALOG = { running: true, busy: true, dialog: true, turns: null };

const replySchema = z.object({
  text: z.string().min(1).max(20000),
  mode: z.enum(['auto', 'attach', 'resume']).optional(),
  ...messageSenderSchema,
});
const paneSchema = z.object({ text: typedTextSchema(100000), ...messageSenderSchema });
const validate = (schema) => (req, res, next) => {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Validation failed' });
  req.body = parsed.data;
  return next();
};

describe('agent message routes over a real delivery queue', () => {
  let probeState;
  let row;
  let typed;
  let failure;
  let paneRunning;
  let refuse;
  let queue;
  let accepted;
  let replySession;
  let server;
  let base;

  beforeEach(async () => {
    probeState = IDLE;
    row = JOB;
    typed = [];
    accepted = [];
    failure = null;
    paneRunning = true;
    refuse = false;
    replySession = vi.fn(async () => ({ delivered: true, queued: false, mode: 'attach' }));
    queue = createDeliveryQueue({
      file: null,
      probe: async () => probeState,
      deliver: async (target, text) => {
        if (failure) throw new Error(failure);
        typed.push([target.via === 'pane' ? target.paneId : target.id, text]);
      },
      log: quiet,
    });
    // the guard of the real routes refuses an ending (`/exit`, a `!` line) of an orchestrator
    const guardEnding = async (req, res) => {
      if (!refuse) return false;
      res.status(403).json({ error: 'refused' });
      return true;
    };
    // the thread lookup is the edge: a sender that works in a thread gets the tag of that thread
    const tagPeerMessage = async (req) =>
      req.body.from ? taggedText(req.body.text, TAG) : req.body.text;
    const app = express();
    app.use(express.json());
    app.post(
      AGENT_REPLY_PATH,
      validate(replySchema),
      createReplyHandler({
        queue,
        liveJob: async (id) => (row && row.id === id ? row : null),
        replySession,
        guardEnding,
        tagPeerMessage,
        onAccepted: async (req) => accepted.push(req.body.text),
        sendError: (res, error) => res.status(error.status || 500).json({ error: error.message }),
      })
    );
    app.post(
      PANE_MESSAGE_PATH,
      validate(paneSchema),
      createPaneMessageHandler({
        queue,
        paneHasPty: () => paneRunning,
        guardEnding,
        tagPeerMessage,
        onAccepted: async (req) => accepted.push(req.body.text),
      })
    );
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(async () => {
    queue.stop();
    await new Promise((resolve) => server.close(resolve));
  });

  const post = async (route, body) => {
    const response = await fetch(base + route, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const reply = (body, id = 'job1') => post(AGENT_REPLY_PATH.replace(':id', id), body);
  const message = (body, paneId = 'p1') => post(PANE_MESSAGE_PATH.replace(':paneId', paneId), body);

  describe('reply to a background job', () => {
    it('B1: delivers a dialog key at once as an answer, though the job counts as busy', async () => {
      probeState = DIALOG;
      row = WAITING_JOB;
      const res = await reply({ text: '1' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ delivered: true, queued: false });
      expect(typed).toEqual([['job1', '1']]);
      expect(queue.history('job:job1')).toMatchObject([{ source: 'answer', text: '1' }]);
    });

    it('N2: a plain text does not answer the dialog of a job - only an explicit answer does', async () => {
      probeState = DIALOG;
      row = WAITING_JOB;
      const res = await reply({ text: 'yes, go on' });
      expect(res.body).toMatchObject({ delivered: false, queued: true, blocked: 'dialog' });
      expect(typed).toEqual([]);
      expect(queue.heldFor('job:job1')).toMatchObject([{ text: 'yes, go on', source: 'ui' }]);
    });

    it('N2: an explicit answer goes into the dialog of a job that waits in one', async () => {
      probeState = DIALOG;
      row = WAITING_JOB;
      const res = await reply({ text: 'yes, go on', source: 'answer' });
      expect(res.body).toMatchObject({ delivered: true, queued: false });
      expect(typed).toEqual([['job1', 'yes, go on']]);
      expect(queue.history('job:job1')[0].source).toBe('answer');
    });

    it('B1: an answer goes in ahead of the messages that wait, which keep their place', async () => {
      probeState = WORKING;
      const held = await reply({ text: 'when you are done: rebase' });
      expect(held.body).toMatchObject({ delivered: false, queued: true, position: 1 });

      probeState = DIALOG;
      row = WAITING_JOB;
      const answer = await reply({ text: '2' });
      expect(answer.body).toMatchObject({ delivered: true, queued: false });
      expect(typed).toEqual([['job1', '2']]);
      expect(queue.heldFor('job:job1')).toMatchObject([
        { text: 'when you are done: rebase', position: 1, source: 'ui' },
      ]);
    });

    it('a plain message to a job that does not wait for an answer is held while it works', async () => {
      probeState = WORKING;
      const res = await reply({ text: 'when you are done: rebase' });
      expect(res.body).toMatchObject({ delivered: false, queued: true, position: 1 });
      expect(typed).toEqual([]);
      expect(queue.heldFor('job:job1')[0].source).toBe('ui');
    });

    it('an explicit source is kept: a CLI message never answers a dialog', async () => {
      probeState = DIALOG;
      row = WAITING_JOB;
      const res = await reply({ text: '1', source: 'cli' });
      expect(res.body).toMatchObject({ delivered: false, queued: true, blocked: 'dialog' });
      expect(typed).toEqual([]);
    });

    it('M5: a message the queue drops at once is an error with its reason, not a 200', async () => {
      failure = 'Reply not delivered (session is running, no --resume): attach failed';
      const res = await reply({ text: 'hello' });
      expect(res.status).toBe(502);
      expect(res.body).toMatchObject({
        delivered: false,
        queued: false,
        reason: failure,
        error: failure,
      });
    });

    it('a job without a live process is replied to by `replySession`, not queued', async () => {
      row = null;
      const res = await reply({ text: 'continue' });
      expect(res.status).toBe(200);
      expect(replySession).toHaveBeenCalledWith('job1', 'continue', { mode: 'auto' });
      expect(typed).toEqual([]);
      expect(queue.held()).toEqual([]);
    });

    it('mode "resume" goes to `replySession` even for a live job', async () => {
      await reply({ text: 'continue', mode: 'resume' });
      expect(replySession).toHaveBeenCalledWith('job1', 'continue', { mode: 'resume' });
      expect(typed).toEqual([]);
    });

    it('a failing `replySession` answers with its own status', async () => {
      row = null;
      replySession.mockRejectedValue(
        Object.assign(new Error('Session not found'), { status: 404 })
      );
      const res = await reply({ text: 'continue' });
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: 'Session not found' });
    });

    it('stops at a refused ending before anything is sent', async () => {
      refuse = true;
      const res = await reply({ text: '/exit' });
      expect(res.status).toBe(403);
      expect(typed).toEqual([]);
      expect(replySession).not.toHaveBeenCalled();
    });
  });

  describe('peer messages carry the tag of their thread (R1)', () => {
    it('a reply to a live job is tagged before the queue', async () => {
      const res = await reply({ text: `${PEER}done`, from: 'w1' });
      expect(res.status).toBe(200);
      expect(typed).toEqual([['job1', `${PEER.trimEnd()}\n${TAG}\ndone`]]);
    });

    it('a held peer message carries the text exactly as it will be delivered', async () => {
      probeState = WORKING;
      await reply({ text: `${PEER}done`, from: 'w1' });
      expect(queue.heldFor('job:job1')).toMatchObject([
        { text: `${PEER.trimEnd()}\n${TAG}\ndone`, source: 'ui' },
      ]);
    });

    it('a reply that resumes the job is tagged too', async () => {
      row = null;
      await reply({ text: `${PEER}done`, from: 'w1' });
      expect(replySession).toHaveBeenCalledWith(
        'job1',
        `${PEER.trimEnd()}\n${TAG}\ndone`,
        expect.anything()
      );
    });

    it('a dialog key or a `!` line from a linked sender stays untagged', async () => {
      probeState = DIALOG;
      row = WAITING_JOB;
      await reply({ text: '1', from: 'w1' });
      await reply({ text: '!ls', from: 'w1' });
      expect(typed).toEqual([
        ['job1', '1'],
        ['job1', '!ls'],
      ]);
    });

    it('an explicit answer to a dialog stays untagged on both routes', async () => {
      probeState = DIALOG;
      row = WAITING_JOB;
      await reply({ text: 'allow once', from: 'w1', source: 'answer' });
      await message({ text: 'allow once', from: 'w1', source: 'answer' });
      expect(typed).toEqual([
        ['job1', 'allow once'],
        ['p1', 'allow once'],
      ]);
    });

    it('the ending guard sees the text as the sender typed it, not the tagged one', async () => {
      let seen = null;
      const app = express();
      app.use(express.json());
      app.post(
        PANE_MESSAGE_PATH,
        validate(paneSchema),
        createPaneMessageHandler({
          queue,
          paneHasPty: () => true,
          guardEnding: async (req, res) => {
            seen = req.body.text;
            res.status(403).json({ error: 'refused' });
            return true;
          },
          tagPeerMessage: async (req) => taggedText(req.body.text, TAG),
        })
      );
      const local = app.listen(0, '127.0.0.1');
      await new Promise((resolve) => local.once('listening', resolve));
      const res = await fetch(
        `http://127.0.0.1:${local.address().port}${PANE_MESSAGE_PATH.replace(':paneId', 'p1')}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: '/exit', from: 'w1' }),
        }
      );
      await new Promise((resolve) => local.close(resolve));
      expect(res.status).toBe(403);
      expect(seen).toBe('/exit');
    });
  });

  describe('an accepted send is reported once (R1)', () => {
    it('after a delivery, a held message and a resumed reply, not after a failure', async () => {
      await message({ text: 'one' });
      probeState = WORKING;
      await message({ text: 'two' });
      expect(accepted).toEqual(['one', 'two']);
      row = null;
      await reply({ text: 'three' });
      expect(accepted).toEqual(['one', 'two', 'three']);
      failure = 'pty write failed';
      probeState = IDLE;
      await message({ text: 'four' }, 'p2');
      paneRunning = false;
      await message({ text: 'five' }, 'p3');
      expect(accepted).toEqual(['one', 'two', 'three']);
    });
  });

  describe('message to a pane', () => {
    it('is 404 when the pane runs no agent terminal, and queues nothing', async () => {
      paneRunning = false;
      const res = await message({ text: 'hello' });
      expect(res.status).toBe(404);
      expect(queue.held()).toEqual([]);
      expect(typed).toEqual([]);
    });

    it('delivers to an idle agent and holds for a working one', async () => {
      const first = await message({ text: 'one' });
      expect(first.body).toMatchObject({ delivered: true, queued: false });
      expect(typed).toEqual([['p1', 'one']]);

      probeState = WORKING;
      const second = await message({ text: 'two' });
      expect(second.body).toMatchObject({ delivered: false, queued: true, position: 1 });
      expect(typed).toEqual([['p1', 'one']]);
    });

    it('M5: a message the queue drops at once is an error with its reason, not a 200', async () => {
      failure = 'pty write failed';
      const res = await message({ text: 'hello' });
      expect(res.status).toBe(502);
      expect(res.body).toMatchObject({ delivered: false, queued: false, error: failure });
    });

    it('n1: refuses a sender with control characters before it reaches the queue', async () => {
      const res = await message({ text: 'hello', from: 'orch\n  #1  from boss' });
      expect(res.status).toBe(400);
      expect(queue.held()).toEqual([]);
      expect(typed).toEqual([]);
    });
  });
});

describe('sender of a message (n1)', () => {
  const schema = z.object(messageSenderSchema);
  it('is one line without control characters', () => {
    expect(schema.safeParse({ from: 'orch-9' }).success).toBe(true);
    expect(schema.safeParse({ from: 'omp-4f7a:1.2' }).success).toBe(true);
    expect(schema.safeParse({}).success).toBe(true);
    for (const from of ['a\nb', 'a\tb', 'a\x1b[31mred', 'a\x00b', 'a\x7fb']) {
      expect(schema.safeParse({ from }).success).toBe(false);
    }
  });
});

describe('source of a UI reply (B1, N2)', () => {
  it('keys of the peek panel and `!` lines are answers', () => {
    for (const text of ['1', '9', ' 2 ', 'y', 'N', '!ls', '  !git status']) {
      expect(replySource(text)).toBe('answer');
    }
  });

  it('N2: a free text is no answer - not even while the agent waits in a dialog', () => {
    // only an explicit answer (`source: 'answer'`) goes into a dialog: a briefing typed there
    // would answer the permission prompt (spec §4)
    expect(replySource('yes, go on')).toBe('ui');
    expect(replySource('please rebase')).toBe('ui');
    expect(replySource('12')).toBe('ui');
    expect(replySource('no')).toBe('ui');
    expect(replySource('1 and 2')).toBe('ui');
  });
});

describe('the agent terminal of a pane (m3)', () => {
  it('a plain terminal that carries the pane name is no agent terminal', async () => {
    const shell = await openTerminalPty(`agent-pm3-${Date.now()}`, os.tmpdir());
    try {
      expect(paneHasAgentPty('pm3')).toBe(false);
    } finally {
      killPtySession(shell.sessionId);
    }
  });

  it('R1: the sessions name the command they run', async () => {
    // the probe reads the command of the terminal to know the harness of a pane whose row is
    // missing - so the listing has to name it
    const shell = await openTerminalPty(`agent-pm3-${Date.now()}`, os.tmpdir());
    try {
      const session = getAllPtySessions().find((s) => s.id === shell.sessionId);
      expect(session?.shell).toBeTruthy();
    } finally {
      killPtySession(shell.sessionId);
    }
  });
});

describe('the list of the last refresh is emitted again (M7)', () => {
  const saved = {};
  let tmp;
  let agentService;
  let unsubscribe = null;

  beforeAll(async () => {
    // the watcher runs for real, against a `claude` that lists no session and an empty home
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'republish-'));
    const claude = path.join(tmp, 'claude');
    fs.writeFileSync(claude, '#!/bin/sh\necho "[]"\n', { mode: 0o755 });
    const env = {
      HOME: tmp,
      CLAUDE_CONFIG_DIR: path.join(tmp, '.claude'),
      CLAUDE_CLI_PATH: claude,
      DEVORBIT_DATA_PATH: path.join(tmp, 'data'),
    };
    for (const [key, value] of Object.entries(env)) {
      saved[key] = process.env[key];
      process.env[key] = value;
    }
    agentService = await import('../server/services/agentService.js');
  });

  afterAll(() => {
    unsubscribe?.();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('reaches the subscribers although no row changed, and only while a watcher runs', async () => {
    const { agentEvents } = agentService;
    const listed = new Promise((resolve) => agentEvents.once('refresh', resolve));
    unsubscribe = agentService.subscribe();
    const { sessions } = await listed;

    const emitted = [];
    const refreshed = vi.fn();
    const onSessions = (list) => emitted.push(list);
    agentEvents.on('sessions', onSessions);
    agentEvents.on('refresh', refreshed);
    try {
      // emit is synchronous: what the watcher lists meanwhile cannot interleave with these checks
      const refreshedBefore = refreshed.mock.calls.length;
      const emittedBefore = emitted.length;
      agentService.republishSessions();
      expect(emitted.slice(emittedBefore)).toEqual([sessions]);
      // only the rows' subscribers hear it: the pane follower of the orchestrators does not
      expect(refreshed.mock.calls.length).toBe(refreshedBefore);

      unsubscribe();
      unsubscribe = null;
      const emittedAfter = emitted.length;
      agentService.republishSessions();
      expect(emitted.length).toBe(emittedAfter);
    } finally {
      agentEvents.off('sessions', onSessions);
      agentEvents.off('refresh', refreshed);
    }
  }, 20000);
});
