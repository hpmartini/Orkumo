import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Vertrag CLRS (A-11 Punkt 2): after `/clear` an agent whose own background shells still run showed
// Working / "Starting… 0 steps" for good. The CLI keeps such a session `busy` (the shells), and only
// the transcript tail vetoes that; `/clear` starts a new transcript whose records said nothing about
// the turn, so the veto was gone. Records as Claude Code 2.1.346 writes them for `/clear` (probe in
// an isolated Orkumo, NACHWEISE.md AC-1).
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-clear-'));
process.env.CLAUDE_CONFIG_DIR = home;
process.env.CLAUDE_CLI_PATH = '/bin/sh'; // any executable: execFile is mocked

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

const { listSessions, claudeFinalAnswer } = await import('../server/services/agentService.js');
const { createDeliveryProbe } = await import('../server/services/deliveryProbe.js');

let n = 0;
const base = () => ({
  uuid: `u${++n}`,
  sessionId: 'sess',
  isSidechain: false,
  timestamp: new Date(Date.UTC(2026, 11, 14, 17, 0, n)).toISOString(),
});
const user = (content, extra = {}) => ({
  ...base(),
  type: 'user',
  message: { role: 'user', content },
  ...extra,
});
const assistant = (content, stop_reason) => ({
  ...base(),
  type: 'assistant',
  message: { id: `msg${n}`, role: 'assistant', content, stop_reason },
});
const system = (subtype, extra = {}) => ({ ...base(), type: 'system', subtype, ...extra });
const caveat = () =>
  user(
    "<local-command-caveat>The command below was run directly in Claude Code, not sent to you as a request, and its output goes straight to the user. It's recorded here as context for later messages.</local-command-caveat>",
    { isMeta: true }
  );
const command = (name, args = '') =>
  user(
    `<command-name>/${name}</command-name>\n            <command-message>${name}</command-message>\n            <command-args>${args}</command-args>`
  );

/**
 * The new transcript `/clear` starts: bookkeeping, the command and its empty output. With
 * REGRESSION_BREAK=clear the output is missing, as if the reset never ended its turn: the cases
 * below must fail then (scripts/review/regression.mjs checks that they can).
 */
const cleared = () => resetRecords().filter((r) => !BROKEN || r.subtype !== 'local_command');
const BROKEN = process.env.REGRESSION_BREAK === 'clear';
const resetRecords = () => [
  { type: 'mode', mode: 'default', sessionId: 'sess' },
  { type: 'session-owner', sessionId: 'sess' },
  { type: 'derived-from', sessionId: 'sess' },
  caveat(),
  command('clear'),
  system('local_command', {
    content: '<local-command-stdout></local-command-stdout>',
    level: 'info',
    isMeta: false,
  }),
  { type: 'data-flow-records', v: 1, sessionId: 'sess', records: [] },
];
/** `/model <name>` typed after the clear (Hape's flow): the command with args and its output */
const modelSwitch = () => [
  caveat(),
  command('model', 'fable'),
  user('<local-command-stdout>Set model to Fable 5.2</local-command-stdout>'),
];
/** A whole turn: prompt, answer, stop hooks */
const turn = (text) => [
  user(text),
  assistant([{ type: 'text', text: 'zwei' }], 'end_turn'),
  system('stop_hook_summary', { hookCount: 1 }),
  system('turn_duration', { durationMs: 2100 }),
];

const write = (file, records) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return file;
};
/** A background job (like the General-Director) whose turn ended while one of its shells runs */
const job = (id, transcript) => {
  const linkScanPath = write(path.join(home, 'projects', '-w', `${id}.jsonl`), transcript);
  fs.mkdirSync(path.join(home, 'jobs', id), { recursive: true });
  fs.writeFileSync(
    path.join(home, 'jobs', id, 'state.json'),
    JSON.stringify({
      state: 'done',
      tempo: 'idle',
      inFlight: { tasks: 1, queued: 0, kinds: ['local_bash'], drainableMonitors: 0 },
      linkScanPath,
    })
  );
  // the CLI row as listed live after `/clear`: `done`, but `busy` for the running shell
  return { kind: 'background', id, state: 'done', status: 'busy', pid: 4242, cwd: '/w' };
};
/** An interactive terminal in an Orkumo pane, `busy` for its running shell */
const terminal = (sessionId, transcript, pid) => {
  write(path.join(home, 'projects', '-w', `${sessionId}.jsonl`), transcript);
  return { kind: 'interactive', status: 'busy', pid, cwd: '/w', sessionId };
};

beforeAll(() => {
  entries = [
    job('clear000', cleared()),
    job('model000', [...cleared(), ...modelSwitch()]),
    job('prompt00', [...cleared(), user('Antworte nur mit dem Wort: zwei')]),
    job('answer00', [...cleared(), ...turn('Antworte nur mit dem Wort: zwei')]),
    job('goal0000', [
      ...cleared(),
      command('goal', 'ship it'),
      system('local_command', { content: '<local-command-stdout>Goal set</local-command-stdout>' }),
      user('A session-scoped Stop hook is now active', { isMeta: true }),
    ]),
    terminal('term-clear', cleared(), 71),
    terminal('term-model', [...cleared(), ...modelSwitch()], 72),
    terminal('term-prompt', [...cleared(), user('Antworte nur mit dem Wort: zwei')], 73),
  ];
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

const rows = async () => {
  const listed = await listSessions({ all: true });
  return (id) => listed.find((r) => r.id === id || r.sessionId === id);
};

describe('CLRS: the status after /clear', () => {
  it('AC-2: a job whose shells still run waits after /clear, it does not work', async () => {
    const by = await rows();
    expect(by('clear000')).toMatchObject({ turn: 'idle', displayState: 'waiting' });
  });

  it('AC-2: an interactive terminal is not working after /clear', async () => {
    const by = await rows();
    expect(by('term-clear')).toMatchObject({ turn: 'idle', displayState: 'interactive' });
  });

  it('AC-2: /model <name> after /clear runs no turn either', async () => {
    const by = await rows();
    expect(by('model000')).toMatchObject({ turn: 'idle', displayState: 'waiting' });
    expect(by('term-model')).toMatchObject({ turn: 'idle', displayState: 'interactive' });
  });

  it('AC-3: a new prompt after /clear works, its ended turn waits again', async () => {
    const by = await rows();
    expect(by('prompt00')).toMatchObject({ turn: 'working', displayState: 'working' });
    expect(by('term-prompt')).toMatchObject({ turn: 'working', displayState: 'working' });
    expect(by('answer00')).toMatchObject({ turn: 'idle', displayState: 'waiting' });
  });

  it('#415: a message is delivered after /clear while a shell runs, and held during a turn', async () => {
    const probe = createDeliveryProbe({
      listRows: async () => ({ rows: await listSessions({ all: true }), missing: [] }),
      ptySessions: () => [],
      locate: () => null,
      rowsCacheMs: 0,
    });
    const busy = async (id) => (await probe({ via: 'reply', id })).busy;
    expect(await busy('clear000')).toBe(false);
    expect(await busy('answer00')).toBe(false);
    expect(await busy('prompt00')).toBe(true);
  });

  it('a command that starts a turn (/goal) still works after its output', async () => {
    const by = await rows();
    expect(by('goal0000')).toMatchObject({ turn: 'working', displayState: 'working' });
  });

  it('the output of a built-in command is no final answer, and keeps the earlier one', () => {
    const [, , out] = modelSwitch();
    expect(claudeFinalAnswer(out)).toBeNull();
    expect(claudeFinalAnswer(cleared()[5])).toBeNull();
  });
});
