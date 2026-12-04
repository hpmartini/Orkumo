import { describe, it, expect, vi, afterEach, afterAll } from 'vitest';
import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import { QUESTION_CASES } from './fixtures/workingStates.js';

// A question at the end of an agent's last answer counts as "waiting for you" (decision 3 of the threads/status
// redesign). The server reads it from the transcript tail of sessions whose turn ended and puts it on the row as
// `question: { text, source: 'prose' }`; a job that asks and an open dialog keep their own source.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prose-question-'));
const home = path.join(root, 'claude');
process.env.CLAUDE_CONFIG_DIR = home;
process.env.CLAUDE_CLI_PATH = '/bin/sh'; // any executable: execFile is mocked
process.env.HOME = path.join(root, 'home'); // not the omp store of the machine that runs the test
process.env.DEVORBIT_DATA_PATH = path.join(root, 'data');

let entries = [];
vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal();
  const execFile = (cmd, args, opts, cb) => {
    if (args[0] === 'agents') cb(null, JSON.stringify(entries), '');
    else cb(null, '', '');
  };
  return { ...actual, default: { ...actual, execFile }, execFile };
});

const { proseQuestion } = await import('../server/services/proseQuestion.js');
const agents = await import('../server/services/agentService.js');
const omp = await import('../server/services/ompSessions.js');
const { listSessions, deriveDisplayState, withPane, subscribe, triggerRefresh, agentEvents } =
  agents;

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

const ASKED = 'Soll ich den PR erstellen?';
const asked = { text: ASKED, source: 'prose' };

// ---------------------------------------------------------------------------------------------
// the detector
// ---------------------------------------------------------------------------------------------

describe('proseQuestion', () => {
  it.each(QUESTION_CASES.map((c) => [c.label, c.text, c.question]))(
    '%s',
    (_label, text, question) => {
      expect(proseQuestion(text)).toBe(question);
    }
  );

  it('keeps the end of a very long question, where the asking is', () => {
    const long = `${'Ein sehr langer Satz '.repeat(30)}hört mit dieser Frage auf?`;
    const question = proseQuestion(long);
    expect(question.length).toBeLessThanOrEqual(300);
    expect(question.endsWith('hört mit dieser Frage auf?')).toBe(true);
  });

  it('stays fast on one enormous line: agent output must not stall the server', () => {
    // markdown-looking junk with no end to match: unbounded, every "[" scans to the end of the line
    const junk = `${'[x '.repeat(40_000)}Soll ich weitermachen?`;
    const started = Date.now();
    const question = proseQuestion(junk);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(question.endsWith('Soll ich weitermachen?')).toBe(true);
  });

  it('is null for anything that is not text', () => {
    expect(proseQuestion(undefined)).toBeNull();
    expect(proseQuestion(null)).toBeNull();
    expect(proseQuestion(42)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// the display state: a prose question makes an idle row wait for the user, nothing else changes
// ---------------------------------------------------------------------------------------------

describe('deriveDisplayState with a prose question', () => {
  it('never takes over from a running turn, a failure, a stop or a loop', () => {
    expect(
      deriveDisplayState({
        kind: 'background',
        state: 'working',
        status: 'busy',
        tempo: 'active',
        question: asked,
      })
    ).toBe('working');
    expect(deriveDisplayState({ kind: 'background', state: 'failed', question: asked })).toBe(
      'failed'
    );
    expect(deriveDisplayState({ kind: 'background', state: 'stopped', question: asked })).toBe(
      'stopped'
    );
    expect(
      deriveDisplayState({
        kind: 'background',
        state: 'working',
        tempo: 'idle',
        loop: { routine: 'x' },
        question: asked,
      })
    ).toBe('loop');
    expect(deriveDisplayState({ kind: 'interactive', status: 'busy', question: asked })).toBe(
      'working'
    );
  });

  it('turns an idle, finished, waiting-on-tasks, terminal or app row into needs-input', () => {
    const base = { question: asked };
    expect(deriveDisplayState({ kind: 'background', state: 'done', pid: 1, ...base })).toBe(
      'needs-input'
    );
    expect(deriveDisplayState({ kind: 'background', state: 'done', ...base })).toBe('needs-input');
    expect(deriveDisplayState({ kind: 'interactive', status: 'idle', ...base })).toBe(
      'needs-input'
    );
    expect(deriveDisplayState({ kind: 'app', status: 'idle', ...base })).toBe('needs-input');
  });

  it('a question that the job or a dialog asked changes nothing: they already wait', () => {
    const job = { text: 'Welche Variante?', source: 'job' };
    expect(deriveDisplayState({ kind: 'background', state: 'blocked', question: job })).toBe(
      'needs-input'
    );
    expect(
      deriveDisplayState({
        kind: 'background',
        state: 'working',
        status: 'busy',
        tempo: 'active',
        question: job,
      })
    ).toBe('working');
  });
});

describe('withPane with a prose question', () => {
  const panes = new Map([
    [4242, { paneId: 'orch-abc', active: true }],
    [77, { paneId: 'work-def', active: false }],
  ]);

  it('a terminal row that asked waits for you, but works while its pane prints', () => {
    const row = (pid, extra = {}) => ({
      id: `interactive-${pid}`,
      kind: 'interactive',
      pid,
      status: 'idle',
      question: asked,
      ...extra,
    });
    expect(withPane(row(77), panes)).toMatchObject({
      paneId: 'work-def',
      displayState: 'needs-input',
      question: asked,
    });
    expect(withPane(row(4242), panes).displayState).toBe('working');
    expect(withPane(row(77, { status: 'busy', turn: 'working' }), panes).displayState).toBe(
      'working'
    );
  });

  it('a terminal row whose transcript shows an ended turn is not working, whatever its pane prints', () => {
    const row = (extra) => ({
      id: 'interactive-4242',
      kind: 'interactive',
      pid: 4242,
      turn: 'idle',
      ...extra,
    });
    expect(withPane(row({ status: 'idle' }), panes).displayState).toBe('interactive');
    // a background task keeps the status busy after the turn ended
    expect(withPane(row({ status: 'busy' }), panes).displayState).toBe('interactive');
    // the ended turn's final question stands
    expect(withPane(row({ status: 'idle', question: asked }), panes).displayState).toBe(
      'needs-input'
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Claude transcripts: background jobs, terminals, app sessions
// ---------------------------------------------------------------------------------------------

// Record shapes as Claude Code writes them (anonymised)
let n = 0;
const base = () => ({
  uuid: `u${++n}`,
  sessionId: 'sess',
  isSidechain: false,
  timestamp: new Date(Date.UTC(2026, 11, 1, 9, 0, n)).toISOString(),
});
const userRecord = (content) => ({ ...base(), type: 'user', message: { role: 'user', content } });
const assistantRecord = (content, stop_reason, id = `msg${n}`) => ({
  ...base(),
  type: 'assistant',
  message: { id, role: 'assistant', content, stop_reason },
});
const system = (subtype, extra = {}) => ({ ...base(), type: 'system', subtype, ...extra });
const toolCall = () =>
  assistantRecord([{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} }], 'tool_use');
const toolResult = () =>
  userRecord([{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }]);
const interrupt = () =>
  userRecord([{ type: 'text', text: '[Request interrupted by user for tool use]' }]);
/** The end of a turn as Claude Code writes it: thinking and text are two records of one message, then the stop hooks */
const answer = (text) => {
  const id = `msg-answer-${n}`;
  return [
    assistantRecord([{ type: 'thinking', thinking: '' }], 'end_turn', id),
    assistantRecord([{ type: 'text', text }], 'end_turn', id),
    { ...base(), type: 'attachment', attachment: { type: 'hook_success' } },
    system('stop_hook_summary', { hookCount: 4, level: 'suggestion' }),
    system('turn_duration', { durationMs: 41210 }),
    { type: 'last-prompt', lastPrompt: 'prüfe den Build', sessionId: 'sess' },
  ];
};
/** A whole turn: the prompt, a tool call, and `text` as the final answer */
const turn = (text) => [userRecord('prüfe den Build'), toolCall(), toolResult(), ...answer(text)];

const write = (file, records) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return file;
};
const transcript = (name) => path.join(home, 'projects', '-w', `${name}.jsonl`);

/** A background job: its `claude agents --json` entry, its job file and the transcript the job writes */
const job = (id, { cli = {}, state = {}, records }) => {
  const linkScanPath = write(transcript(id), records);
  fs.mkdirSync(path.join(home, 'jobs', id), { recursive: true });
  fs.writeFileSync(
    path.join(home, 'jobs', id, 'state.json'),
    JSON.stringify({ state: 'done', tempo: 'idle', ...state, linkScanPath })
  );
  return {
    kind: 'background',
    id,
    name: id,
    state: 'done',
    status: 'idle',
    pid: 4242,
    cwd: '/w',
    ...cli,
  };
};
/** A Claude terminal session (`claude` in a pane or terminal) and its transcript */
const terminal = (pid, { cli = {}, records }) => {
  const sessionId = `term-${pid}`;
  write(transcript(sessionId), records);
  return { kind: 'interactive', pid, cwd: '/w', sessionId, status: 'idle', ...cli };
};
const rowsOf = async (...rows) => {
  entries = rows;
  const listed = await listSessions({ all: true });
  return Object.fromEntries(listed.map((row) => [row.id, row]));
};

describe('Claude background jobs - the question at the end of the last turn', () => {
  it.each(QUESTION_CASES.map((c, i) => [c.label, c.text, c.question, i]))(
    '%s',
    async (_label, text, question, i) => {
      const id = `case-${i}`;
      const rows = await rowsOf(job(id, { records: turn(text) }));
      expect(rows[id].displayState).toBe(question ? 'needs-input' : 'idle');
      expect(rows[id].question).toEqual(question ? { text: question, source: 'prose' } : null);
    }
  );

  it('a finished job without a process whose last answer asks still waits for you', async () => {
    const rows = await rowsOf(
      job('done-ask', {
        cli: { status: null, pid: null },
        records: turn(ASKED),
      })
    );
    expect(rows['done-ask']).toMatchObject({ displayState: 'needs-input', question: asked });
  });

  it('a session that waits on its own tasks after asking waits for you first', async () => {
    const rows = await rowsOf(
      job('tasks-ask', {
        cli: { state: 'working', status: 'busy' },
        state: {
          state: 'working',
          tempo: 'active',
          inFlight: { tasks: 2, queued: 0, kinds: ['local_agent'], drainableMonitors: 0 },
        },
        records: turn(ASKED),
      })
    );
    expect(rows['tasks-ask']).toMatchObject({ displayState: 'needs-input', question: asked });
  });

  it('a newer user message clears the question', async () => {
    const rows = await rowsOf(
      job('answered', { records: [...turn(ASKED), userRecord('ja bitte')] })
    );
    expect(rows.answered).toMatchObject({ displayState: 'idle', question: null });
  });

  it('a turn that runs again is working and asks nothing', async () => {
    const rows = await rowsOf(
      job('again', {
        cli: { state: 'working', status: 'busy' },
        state: { state: 'working', tempo: 'active' },
        records: [...turn(ASKED), userRecord('ja bitte'), toolCall()],
      })
    );
    expect(rows.again).toMatchObject({ displayState: 'working', question: null });
  });

  it('a hand-back or a task notification after the question starts the next turn', async () => {
    const handBack = userRecord(
      'Another Claude session sent a message: <agent-message from="a1"> [Subagent hand-back] report'
    );
    const rows = await rowsOf(job('back', { records: [...turn(ASKED), handBack] }));
    expect(rows.back).toMatchObject({ displayState: 'idle', question: null });
  });

  it('an interrupted turn is no question, also not the one before it', async () => {
    const rows = await rowsOf(
      job('esc', { records: [...turn(ASKED), userRecord('weiter'), toolCall(), interrupt()] }),
      job('esc-1', { records: [userRecord('prüfe'), toolCall(), interrupt()] })
    );
    expect(rows.esc).toMatchObject({ displayState: 'idle', question: null });
    expect(rows['esc-1']).toMatchObject({ displayState: 'idle', question: null });
  });

  it('text with a "?" before a tool call is no end of turn', async () => {
    const text = [{ type: 'text', text: 'Ich prüfe kurz die Logs, okay?' }];
    const records = [
      userRecord('prüfe den Build'),
      assistantRecord(text, 'tool_use', 'msg-tool'),
      assistantRecord(
        [{ type: 'tool_use', id: 'toolu_2', name: 'Bash', input: {} }],
        'tool_use',
        'msg-tool'
      ),
    ];
    const rows = await rowsOf(job('tool-after', { records }));
    expect(rows['tool-after']).toMatchObject({ displayState: 'idle', question: null });
  });

  it('only the final message of the turn counts, however many records it spans', async () => {
    const message = (id, text) => assistantRecord([{ type: 'text', text }], 'end_turn', id);
    const rows = await rowsOf(
      // the question is in the second record of the final message
      job('span', {
        records: [
          userRecord('prüfe'),
          message('m1', 'Der Build läuft durch.'),
          message('m1', ASKED),
        ],
      }),
      // an earlier message asked, the final one did not
      job('earlier', {
        records: [userRecord('prüfe'), message('m1', ASKED), message('m2', 'Fertig.')],
      }),
      // the final message asks, the one before it did not
      job('later', {
        records: [userRecord('prüfe'), message('m1', 'Fertig.'), message('m2', ASKED)],
      })
    );
    expect(rows.span.question).toEqual(asked);
    expect(rows.earlier.question).toBeNull();
    expect(rows.later.question).toEqual(asked);
  });

  it('a failed, a stopped and a looping job keep their state', async () => {
    const rows = await rowsOf(
      job('fail', { cli: { state: 'failed', status: null, pid: null }, records: turn(ASKED) }),
      job('stop', { cli: { state: 'stopped', status: null, pid: null }, records: turn(ASKED) }),
      job('loop', {
        cli: { state: 'working', status: 'idle' },
        state: { state: 'working', tempo: 'idle', routine: 'nightly' },
        records: turn(ASKED),
      })
    );
    expect(rows.fail).toMatchObject({ displayState: 'failed', question: null });
    expect(rows.stop).toMatchObject({ displayState: 'stopped', question: null });
    expect(rows.loop).toMatchObject({ displayState: 'loop', question: null });
  });

  describe('a job that asks', () => {
    const blocked = (id, state, cli = {}) =>
      job(id, {
        cli: { state: 'blocked', ...cli },
        state: { state: 'blocked', ...state },
        records: turn('Soll ich noch etwas anderes prüfen?'),
      });

    it('names its own question as the source, ahead of the prose of the last answer', async () => {
      const rows = await rowsOf(
        blocked('ask-1', {
          needs: 'Variante A oder B?',
          needsAsk: { id: 'a1', text: 'Welche Variante soll ich nehmen: A oder B?' },
        }),
        blocked('ask-2', { needs: 'Variante A oder B?' }),
        blocked('ask-3', { detail: 'PR offen, Merge fehlt' }, { waitingFor: 'permission' }),
        blocked('ask-4', { detail: 'PR offen, Merge fehlt' })
      );
      expect(rows['ask-1']).toMatchObject({
        displayState: 'needs-input',
        question: { text: 'Welche Variante soll ich nehmen: A oder B?', source: 'job' },
      });
      expect(rows['ask-2'].question).toEqual({ text: 'Variante A oder B?', source: 'job' });
      // no ask text: the dialog the CLI reports, then the job's detail line
      expect(rows['ask-3'].question).toEqual({ text: 'permission', source: 'job' });
      expect(rows['ask-4'].question).toEqual({ text: 'PR offen, Merge fehlt', source: 'job' });
    });
  });
});

describe('Claude terminal sessions - the question at the end of the last turn', () => {
  it('an idle terminal whose last answer asks waits for you; one that did not stays interactive', async () => {
    const rows = await rowsOf(
      terminal(101, { records: turn(ASKED) }),
      terminal(102, { records: turn('Fertig. Alle Tests laufen.') })
    );
    expect(rows['interactive-101']).toMatchObject({ displayState: 'needs-input', question: asked });
    expect(rows['interactive-102']).toMatchObject({ displayState: 'interactive', question: null });
  });

  it('an open dialog wins over the prose question', async () => {
    const rows = await rowsOf(
      terminal(103, { cli: { waitingFor: 'permission' }, records: turn(ASKED) })
    );
    expect(rows['interactive-103']).toMatchObject({
      displayState: 'needs-input',
      question: { text: 'permission', source: 'dialog' },
    });
  });

  it('a terminal that works is working, whatever its last answer asked', async () => {
    const rows = await rowsOf(
      terminal(104, {
        cli: { status: 'busy' },
        records: [...turn(ASKED), userRecord('ja bitte'), toolCall()],
      })
    );
    expect(rows['interactive-104']).toMatchObject({ displayState: 'working', question: null });
  });

  it('a terminal whose turn ended but whose own tasks keep it busy waits for you', async () => {
    const rows = await rowsOf(terminal(105, { cli: { status: 'busy' }, records: turn(ASKED) }));
    expect(rows['interactive-105']).toMatchObject({ displayState: 'needs-input', question: asked });
  });
});

describe('Claude app sessions - the question at the end of the last turn', () => {
  it('an app session that is idle and asked waits for you', async () => {
    const uuid = '7e19734e-a75b-519d-8b5a-47668dfe5574';
    fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
    fs.writeFileSync(
      path.join(home, 'sessions', '9001.json'),
      JSON.stringify({
        kind: 'interactive',
        bridgeSessionId: 'session_01D4z4TC53UyrwHVYaCd5x3m',
        sessionId: uuid,
        cwd: '/w',
      })
    );
    write(transcript(uuid), turn(ASKED));
    const rows = await rowsOf({
      kind: 'interactive',
      pid: 9001,
      cwd: '/w',
      sessionId: uuid,
      status: 'idle',
    });
    expect(rows['interactive-9001']).toMatchObject({
      kind: 'app',
      displayState: 'needs-input',
      question: asked,
    });
  });
});

/** Runs `run` and counts how often a file was opened and how many bytes of it were read */
const countReads = async (run) => {
  const realOpen = fsp.open.bind(fsp);
  const seen = { opens: 0, bytes: 0 };
  const spy = vi.spyOn(fsp, 'open').mockImplementation(async (...args) => {
    const handle = await realOpen(...args);
    const read = handle.read.bind(handle);
    handle.read = async (...rest) => {
      const result = await read(...rest);
      seen.bytes += result.bytesRead;
      return result;
    };
    seen.opens += 1;
    return handle;
  });
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
  return seen;
};

describe('Claude transcripts - what is read, and when', () => {
  it('reads only the tail of a long transcript, and a file that did not change not again', async () => {
    const filler = Array.from({ length: 3000 }, () => userRecord('x'.repeat(1000)));
    const row = job('long', { records: [...filler, ...turn(ASKED)] });
    const size = fs.statSync(transcript('long')).size;
    expect(size).toBeGreaterThan(3_000_000);

    const first = await countReads(async () => {
      expect((await rowsOf(row)).long.question).toEqual(asked);
    });
    expect(first.bytes).toBeGreaterThan(0);
    expect(first.bytes).toBeLessThan(512 * 1024);

    const again = await countReads(async () => {
      expect((await rowsOf(row)).long.question).toEqual(asked);
    });
    expect(again).toEqual({ opens: 0, bytes: 0 });
  });

  it('follows the file: a new answer replaces the question, an answer of the user clears it', async () => {
    const row = job('follow', { records: turn(ASKED) });
    expect((await rowsOf(row)).follow.question).toEqual(asked);

    fs.appendFileSync(
      transcript('follow'),
      [...turn('Soll ich auch die Doku anpassen?')].map((r) => JSON.stringify(r)).join('\n') + '\n'
    );
    expect((await rowsOf(row)).follow.question).toEqual({
      text: 'Soll ich auch die Doku anpassen?',
      source: 'prose',
    });

    fs.appendFileSync(transcript('follow'), JSON.stringify(userRecord('ja, bitte')) + '\n');
    expect((await rowsOf(row)).follow).toMatchObject({ displayState: 'idle', question: null });
  });
});

describe('snapshotKey - a changed question reaches the SSE clients', () => {
  it('pushes the sessions again when only the question of a row changed', async () => {
    const row = job('sse-ask', { records: turn(ASKED) });
    entries = [row];
    const seen = [];
    const onSessions = (sessions) => seen.push(sessions);
    const questionOf = (sessions) => sessions.find((s) => s.id === 'sse-ask').question;
    agentEvents.on('sessions', onSessions);
    const unsubscribe = subscribe();
    try {
      await vi.waitFor(() => expect(seen).toHaveLength(1), { timeout: 5000 });
      expect(questionOf(seen[0])).toEqual(asked);

      // the agent finished another turn with another question: state, detail and name stay the same
      write(transcript('sse-ask'), [...turn(ASKED), ...turn('Soll ich auch die Doku anpassen?')]);
      triggerRefresh();
      await vi.waitFor(() => expect(seen).toHaveLength(2), { timeout: 2500 });
      expect(questionOf(seen[1])).toEqual({
        text: 'Soll ich auch die Doku anpassen?',
        source: 'prose',
      });
    } finally {
      unsubscribe();
      agentEvents.off('sessions', onSessions);
    }
  });

  it('tells a row apart by its question and by how many of its messages are held', () => {
    const row = {
      state: 'done',
      displayState: 'idle',
      status: 'idle',
      detail: null,
      name: 'a',
      pinned: false,
      order: null,
      links: [],
    };
    const key = agents.snapshotKey;
    expect(key({ ...row, question: { ...asked } })).toBe(key({ ...row, question: { ...asked } }));
    expect(key({ ...row, question: asked })).not.toBe(key({ ...row, question: null }));
    expect(key({ ...row, question: asked })).not.toBe(
      key({ ...row, question: { ...asked, text: 'Soll ich auch die Doku anpassen?' } })
    );
    expect(key({ ...row, question: asked })).not.toBe(
      key({ ...row, question: { ...asked, source: 'dialog' } })
    );
    expect(key({ ...row, held: [{ id: 'm1' }] })).not.toBe(key(row));
    expect(key({ ...row, held: [{ id: 'm1' }, { id: 'm2' }] })).not.toBe(
      key({ ...row, held: [{ id: 'm1' }] })
    );
  });
});

// ---------------------------------------------------------------------------------------------
// omp / pi session files
// ---------------------------------------------------------------------------------------------

const ompRecord = (role, content, extra = {}) => ({
  type: 'message',
  id: `r${++n}`,
  message: { role, content, ...extra },
});
const ompAnswer = (text, stopReason = 'stop') =>
  ompRecord(
    'assistant',
    [
      { type: 'thinking', thinking: '' },
      { type: 'text', text },
    ],
    {
      stopReason,
    }
  );
const ompToolCall = (name = 'bash') =>
  ompRecord('assistant', [{ type: 'toolCall', id: 'toolu_1', name, arguments: {} }], {
    stopReason: 'toolUse',
  });
const ompToolStart = (toolName = 'bash') => ({
  type: 'custom',
  customType: 'tool_execution_start',
  data: { toolCallId: 'toolu_1', toolName },
});
const ompToolResult = () => ompRecord('toolResult', [{ type: 'text', text: 'ok' }]);
const sessionExit = () => ({ type: 'custom', customType: 'session_exit', data: {} });
const ompTurn = (text, stopReason) => [
  ompToolCall(),
  ompToolStart(),
  ompToolResult(),
  ompAnswer(text, stopReason),
];

/** `sessions`: `{ id, records, pid? }` in a fresh sessions folder; rows by session id */
const ompRows = async (sessions, { panes } = {}) => {
  const dir = fs.mkdtempSync(path.join(root, 'omp-'));
  const running = new Map();
  for (const { id, records, pid } of sessions) {
    const file = path.join(dir, '-w', `2026-12-01T09-00-00-000Z_${id}.jsonl`);
    write(file, [
      { type: 'title', v: 1, title: `Sitzung ${id.slice(0, 8)}` },
      { type: 'session', version: 3, id, timestamp: '2026-12-01T09:00:00.000Z', cwd: '/w' },
      ompRecord('user', [{ type: 'text', text: 'prüfe den Build' }]),
      ...records,
    ]);
    if (pid) running.set(file, pid);
  }
  const rows = await omp.listOmpSessions({ sessionsDir: dir, running, panes });
  return { dir, rows: Object.fromEntries(rows.map((row) => [row.sessionId, row])) };
};
const ompId = (i) => `01a1e${i.toString(16).padStart(3, '0')}-bafe-7128-b415-8612c599aa56`;

describe('omp sessions - the question at the end of the last turn', () => {
  it.each(QUESTION_CASES.map((c, i) => [c.label, c.text, c.question, i]))(
    '%s',
    async (_label, text, question, i) => {
      const { rows } = await ompRows([{ id: ompId(i), pid: 4242, records: ompTurn(text) }]);
      const row = rows[ompId(i)];
      expect(row.displayState).toBe(question ? 'needs-input' : 'idle');
      expect(row.question).toEqual(question ? { text: question, source: 'prose' } : null);
      // a question in the text is no dialog: the row does not wait on one
      expect(row).toMatchObject({ waitingFor: null, status: 'idle' });
    }
  );

  it('a session nobody runs any more whose last answer asks still waits for you', async () => {
    const { rows } = await ompRows([
      { id: ompId(1), records: [...ompTurn(ASKED), sessionExit()] },
      { id: ompId(2), records: [...ompTurn('Fertig.'), sessionExit()] },
    ]);
    expect(rows[ompId(1)]).toMatchObject({
      pid: null,
      displayState: 'needs-input',
      question: asked,
    });
    expect(rows[ompId(2)]).toMatchObject({ pid: null, displayState: 'completed', question: null });
  });

  it('a newer message of the user or a tool call means work, not a question', async () => {
    const { rows } = await ompRows(
      [
        {
          id: ompId(1),
          pid: 11,
          records: [...ompTurn(ASKED), ompRecord('user', [{ type: 'text', text: 'ja' }])],
        },
        { id: ompId(2), pid: 12, records: [...ompTurn(ASKED), ompToolCall(), ompToolStart()] },
        { id: ompId(3), pid: 13, records: ompTurn(ASKED) },
      ],
      { panes: new Map([[13, { paneId: 'pane-3', active: true }]]) }
    );
    for (const i of [1, 2]) {
      expect(rows[ompId(i)]).toMatchObject({ displayState: 'working', question: null });
    }
    // a pane that still prints after the ended turn (the TUI redraws) hides nothing: the
    // transcript says the turn ended, so the question stands
    expect(rows[ompId(3)]).toMatchObject({
      displayState: 'needs-input',
      question: { source: 'prose' },
    });
  });

  it('an answer that was cut off or failed is no question', async () => {
    const { rows } = await ompRows([
      { id: ompId(1), pid: 11, records: ompTurn(ASKED, 'aborted') },
      { id: ompId(2), pid: 12, records: ompTurn(ASKED, 'error') },
      { id: ompId(3), pid: 13, records: ompTurn(ASKED, 'length') },
    ]);
    for (const i of [1, 2, 3]) {
      expect(rows[ompId(i)]).toMatchObject({ displayState: 'idle', question: null });
    }
  });

  it('the ask dialog wins over the prose question', async () => {
    const { rows } = await ompRows([
      {
        id: ompId(1),
        pid: 11,
        records: [...ompTurn(ASKED), ompToolCall('ask'), ompToolStart('ask')],
      },
    ]);
    expect(rows[ompId(1)]).toMatchObject({
      displayState: 'needs-input',
      status: 'waiting',
      waitingFor: 'ask',
      question: { text: 'ask', source: 'dialog' },
    });
  });

  it('a session that waits on a subagent after asking waits for you', async () => {
    const { dir, rows: before } = await ompRows([
      { id: ompId(1), pid: 11, records: ompTurn(ASKED) },
    ]);
    expect(before[ompId(1)].displayState).toBe('needs-input');
    // its subagent works on in the artifact folder, written after the parent's last write
    const file = fs.readdirSync(path.join(dir, '-w'))[0];
    const folder = path.join(dir, '-w', file.replace(/\.jsonl$/, ''));
    write(path.join(folder, 'Worker.jsonl'), [
      ompRecord('user', [{ type: 'text', text: 'x' }]),
      ompToolCall(),
    ]);
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(path.join(folder, 'Worker.jsonl'), later, later);
    const rows = await omp.listOmpSessions({
      sessionsDir: dir,
      running: new Map([[path.join(dir, '-w', file), 11]]),
    });
    expect(rows[0]).toMatchObject({ displayState: 'needs-input', question: asked });
  });

  it('reads only the tail of a long session, and a file that did not change not again', async () => {
    const output = ompRecord('toolResult', [{ type: 'text', text: 'ä'.repeat(1000) }]);
    const filler = Array.from({ length: 3000 }, () => output);
    let listed;
    const first = await countReads(async () => {
      listed = await ompRows([{ id: ompId(1), pid: 11, records: [...filler, ...ompTurn(ASKED)] }]);
    });
    const { dir, rows } = listed;
    expect(rows[ompId(1)].question).toEqual(asked);
    const file = path.join(dir, '-w', fs.readdirSync(path.join(dir, '-w'))[0]);
    expect(fs.statSync(file).size).toBeGreaterThan(3_000_000);
    // the head, the turn state and the question: a few chunks, not the file
    expect(first.bytes).toBeGreaterThan(0);
    expect(first.bytes).toBeLessThan(1024 * 1024);

    const again = await countReads(async () => {
      const [row] = await omp.listOmpSessions({ sessionsDir: dir, running: new Map([[file, 11]]) });
      expect(row.question).toEqual(asked);
    });
    expect(again).toEqual({ opens: 0, bytes: 0 });
  });
});
