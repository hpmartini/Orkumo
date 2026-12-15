import { describe, it, expect, vi, afterEach } from 'vitest';

// Fake holder: only the spawn spec matters here
const specs = vi.hoisted(() => []);
vi.mock('../server/services/heldPty.js', () => ({
  heldPtySockets: () => [],
  removeStaleSocket: () => {},
  connectHeldPty: async () => null,
  spawnHeldPty: async (spec) => {
    specs.push(spec);
    return {
      pid: 4242,
      hello: { id: spec.id, kind: spec.kind, cwd: spec.cwd, file: spec.file, backlog: '' },
      start() {},
      onData() {},
      onExit() {},
      write() {},
      kill() {},
    };
  },
}));

const { openTerminalPty, killPtySession } = await import('../server/services/ptyService.js');

const { runOnHost } = await import('../server/services/agentService.js');

const LAUNCHER = {
  DEVORBIT_DATA_PATH: '/tmp/orkumo-live-data',
  NO_COLOR: '1',
  FORCE_COLOR: '0',
  CI: 'true',
  TERM: 'dumb',
  // started from Ghostty (inside an omp session): that emulator's identity, not xterm.js's
  TERM_PROGRAM: 'ghostty',
  TERMINFO: '/Applications/Ghostty.app/Contents/Resources/terminfo',
  GHOSTTY_RESOURCES_DIR: '/Applications/Ghostty.app/Contents/Resources/ghostty',
  PI_SESSION_ID: '01a1c75d-ad18-761a-b3ba-80f60511ae06',
  // Orkumo restarted from a Claude Code shell
  CLAUDECODE: '1',
  CLAUDE_CODE_SESSION_ID: '8c0fc9cf-0000-4000-8000-000000000000',
  CLAUDE_CODE_ENTRYPOINT: 'cli',
  CLAUDE_CODE_CHILD_SESSION: '1',
};

describe('PTY env when the server was launched from an agent or CI shell', () => {
  const saved = Object.fromEntries(Object.keys(LAUNCHER).map((k) => [k, process.env[k]]));
  afterEach(() => {
    killPtySession('env-test');
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('keeps color-disabling launcher variables out of the terminal', async () => {
    Object.assign(process.env, LAUNCHER);
    await openTerminalPty('env-test', '/tmp', 80, 24, { command: 'claude', args: ['attach', 'x'] });
    const { env } = specs.at(-1);
    expect(env).not.toHaveProperty('NO_COLOR');
    expect(env).not.toHaveProperty('FORCE_COLOR');
    expect(env).not.toHaveProperty('CI');
    expect(env.TERM).toBe('xterm-256color');
    expect(env.COLORTERM).toBe('truecolor');
  });

  it('drops the launching terminal’s identity, so TUIs probe xterm.js instead (Kitty graphics)', async () => {
    Object.assign(process.env, LAUNCHER);
    await openTerminalPty('env-test', '/tmp', 80, 24, { command: 'claude', args: ['attach', 'x'] });
    const { env } = specs.at(-1);
    for (const key of ['TERM_PROGRAM', 'TERMINFO', 'GHOSTTY_RESOURCES_DIR', 'PI_SESSION_ID'])
      expect(env).not.toHaveProperty(key);
    expect(env.HOME).toBeTruthy();
  });

  it('drops the launching agent session, so `orkumo send` in a pane does not sign as it', async () => {
    Object.assign(process.env, LAUNCHER);
    await openTerminalPty('env-test', '/tmp', 80, 24, { command: 'claude', args: ['attach', 'x'] });
    const { env } = specs.at(-1);
    for (const key of [
      'PI_SESSION_ID',
      'CLAUDECODE',
      'CLAUDE_CODE_SESSION_ID',
      'CLAUDE_CODE_ENTRYPOINT',
      'CLAUDE_CODE_CHILD_SESSION',
    ])
      expect(env).not.toHaveProperty(key);
  });

  // A dev server started by an agent would otherwise write into the running app's data folder
  it('keeps the data folder of the running app out of panes and background jobs', async () => {
    Object.assign(process.env, LAUNCHER);
    await openTerminalPty('env-test', '/tmp', 80, 24, { command: 'claude', args: ['attach', 'x'] });
    expect(specs.at(-1).env).not.toHaveProperty('DEVORBIT_DATA_PATH');
    const job = await runOnHost('/bin/sh', ['-c', 'printf %s "${DEVORBIT_DATA_PATH-unset}"']);
    expect(job.stdout).toBe('unset');
  });

  it('still passes them when the caller sets them explicitly', async () => {
    Object.assign(process.env, LAUNCHER);
    await openTerminalPty('env-test', '/tmp', 80, 24, {
      command: 'claude',
      args: ['attach', 'x'],
      env: { NO_COLOR: '1' },
    });
    expect(specs.at(-1).env.NO_COLOR).toBe('1');
  });
});

const { paneEnv, paneIdOf } = await import('../config/ptyEnv.js');

describe('paneEnv (pty-host and ptyService share it)', () => {
  it('names the pane of an agent PTY id, nothing for other PTYs', () => {
    expect(paneIdOf('agent-orch-abc-1700')).toBe('orch-abc');
    expect(paneEnv('agent-orch-abc-1700')).toEqual({ ORKUMO_PANE_ID: 'orch-abc' });
    expect(paneEnv('session-17')).toEqual({});
    expect(paneEnv(undefined)).toEqual({});
  });
});
