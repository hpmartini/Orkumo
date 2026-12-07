import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// PTYs run in holder processes: keep those out of the unit test
vi.mock('../server/services/heldPty.js', () => ({
  heldPtySockets: () => [],
  removeStaleSocket: () => {},
  connectHeldPty: async () => null,
  spawnHeldPty: vi.fn(),
}));

const mod = await import('../server/services/agentService.js');
const {
  buildDispatchArgs,
  parseDispatchOutput,
  parseRemoveHints,
  parseDaemonStatus,
  deriveDisplayState,
  extractPrLinks,
  projectSlug,
} = mod;

describe('agentService - buildDispatchArgs', () => {
  it('builds a plain background prompt', () => {
    expect(buildDispatchArgs({ prompt: 'investigate flaky test' })).toEqual([
      '--bg',
      '--',
      'investigate flaky test',
    ]);
  });

  it('maps every dispatch option to its CLI flag', () => {
    const args = buildDispatchArgs({
      prompt: 'do it',
      name: 'flaky-test-fix',
      agent: 'code-reviewer',
      model: 'opus',
      fallbackModel: 'sonnet',
      effort: 'high',
      permissionMode: 'plan',
      skipPermissions: true,
      allowSkipPermissions: true,
      restricted: true,
      settings: './ci.json',
      addDirs: ['../shared', ' '],
      pluginDirs: ['./plugins'],
      mcpConfigs: ['./mcp.json'],
      strictMcpConfig: true,
    });
    expect(args).toEqual([
      '--bg',
      '--name',
      'flaky-test-fix',
      '--agent',
      'code-reviewer',
      '--model',
      'opus',
      '--fallback-model',
      'sonnet',
      '--effort',
      'high',
      '--permission-mode',
      'plan',
      '--dangerously-skip-permissions',
      '--allow-dangerously-skip-permissions',
      '--restricted',
      '--settings',
      './ci.json',
      '--add-dir',
      '../shared',
      '--plugin-dir',
      './plugins',
      '--mcp-config',
      './mcp.json',
      '--strict-mcp-config',
      '--',
      'do it',
    ]);
  });

  it('uses --exec for shell jobs and --resume for continuations', () => {
    expect(buildDispatchArgs({ exec: 'pytest -x' })).toEqual(['--bg', '--exec', 'pytest -x']);
    expect(buildDispatchArgs({ resume: 'abc', prompt: 'finish the migration' })).toEqual([
      '--bg',
      '--resume',
      'abc',
      '--',
      'finish the migration',
    ]);
    expect(buildDispatchArgs({ resume: 'abc' })).toEqual(['--bg', '--resume', 'abc']);
  });
});

describe('agentService - output parsing', () => {
  it('extracts the session id from `claude --bg` output', () => {
    const output = [
      'Starting background service…',
      'backgrounded · a5df1c0f · hello-agent',
      '  claude agents             list sessions',
      '  claude attach a5df1c0f    open in this terminal',
    ].join('\n');
    expect(parseDispatchOutput(output)).toEqual({
      id: 'a5df1c0f',
      name: 'hello-agent',
      alreadyRunning: false,
    });
  });

  it('falls back to the attach hint and detects copies', () => {
    expect(
      parseDispatchOutput('session already running, started a copy\n  claude attach 12345678')
    ).toMatchObject({
      id: '12345678',
      alreadyRunning: true,
    });
    expect(parseDispatchOutput('nothing useful').id).toBeNull();
  });

  it('parses force flags from a `claude rm` refusal', () => {
    const message =
      'worktree has unpushed commits; rerun with --discard-unpushed abc123@wt-1 or --force-remove-worktree wt-1';
    expect(parseRemoveHints(message)).toEqual({
      discardUnpushed: 'abc123@wt-1',
      forceRemoveWorktree: 'wt-1',
    });
    expect(parseRemoveHints('')).toEqual({ discardUnpushed: null, forceRemoveWorktree: null });
  });

  it('parses daemon status', () => {
    expect(
      parseDaemonStatus('not running\n\nbg sessions:\n  bg workers:   0 in roster.json')
    ).toMatchObject({ running: false, workers: 0 });
    expect(parseDaemonStatus('running pid 4242 version 2.1.276\n  3 workers')).toMatchObject({
      running: true,
      pid: 4242,
      version: '2.1.276',
      workers: 3,
    });
  });
});

describe('agentService - state helpers', () => {
  it('derives display states', () => {
    expect(deriveDisplayState({ kind: 'interactive' })).toBe('interactive');
    // a Claude terminal session: its session file's status
    expect(deriveDisplayState({ kind: 'interactive', status: 'busy' })).toBe('working');
    expect(deriveDisplayState({ kind: 'interactive', status: 'waiting' })).toBe('needs-input');
    expect(
      deriveDisplayState({ kind: 'interactive', status: 'idle', waitingFor: 'permission' })
    ).toBe('needs-input');
    expect(deriveDisplayState({ kind: 'interactive', status: 'idle' })).toBe('interactive');
    // a reply to a finished job runs in its living process
    expect(deriveDisplayState({ kind: 'background', state: 'done', status: 'busy', pid: 7 })).toBe(
      'working'
    );
    expect(
      deriveDisplayState({ kind: 'background', state: 'working', status: 'busy', tempo: 'active' })
    ).toBe('working');
    expect(deriveDisplayState({ kind: 'background', state: 'blocked' })).toBe('needs-input');
    expect(deriveDisplayState({ kind: 'background', state: 'failed' })).toBe('failed');
    expect(deriveDisplayState({ kind: 'background', state: 'stopped' })).toBe('stopped');
    expect(deriveDisplayState({ kind: 'background', state: 'done', status: 'idle', pid: 1 })).toBe(
      'idle'
    );
    expect(deriveDisplayState({ kind: 'background', state: 'done' })).toBe('completed');
    expect(
      deriveDisplayState({
        kind: 'background',
        state: 'working',
        tempo: 'idle',
        loop: { routine: 'x' },
      })
    ).toBe('loop');
  });

  it('extracts PR / MR links from state.json children', () => {
    const links = extractPrLinks([
      { id: '1', href: 'https://github.com/o/r/pull/12', kind: 'pr', title: 'Fix' },
      { id: '2', href: 'https://gitlab.com/o/r/-/merge_requests/3' },
      { id: '3', href: 'https://example.com', kind: 'frame' },
    ]);
    expect(links).toHaveLength(2);
    expect(links[0]).toMatchObject({ number: 12, provider: 'github', title: 'Fix' });
    expect(links[1]).toMatchObject({ number: 3, provider: 'gitlab' });
    expect(extractPrLinks(null)).toEqual([]);
  });

  it('slugs project directories like Claude Code does', () => {
    expect(projectSlug('/home/user/Orkumo')).toBe('-home-user-Orkumo');
  });
});

describe('agentService - agent pane activity', () => {
  afterEach(() => vi.useRealTimers());

  it('an agent PTY printing marks its pane active, its echo of input does not', async () => {
    vi.useFakeTimers({ now: 5_000_000 });
    const { spawnHeldPty } = await import('../server/services/heldPty.js');
    let print = () => {};
    spawnHeldPty.mockResolvedValueOnce({
      pid: 4242,
      hello: { id: 'agent-pane7-1794214000000', cwd: os.tmpdir(), backlog: '' },
      start: () => {},
      onData: (callback) => (print = callback),
      onExit: () => {},
      write: vi.fn(),
      resize: vi.fn(),
      kill: vi.fn(),
    });
    const pty = await import('../server/services/ptyService.js');
    const events = [];
    const listener = (event) => events.push(event);
    pty.ptyEvents.on('activity', listener);
    const id = 'agent-pane7-1794214000000';
    try {
      const opened = await pty.openAgentPty(id, os.tmpdir(), 80, 24, { command: 'claude' });
      expect(opened.success).toBe(true);
      pty.writeToPty(id, 'x');
      print('x'); // the terminal echoes the keystroke
      expect(mod.agentPanes().get(4242)).toEqual({ paneId: 'pane7', active: false });
      await vi.advanceTimersByTimeAsync(500);
      print('⠋ Thinking');
      expect(mod.agentPanes().get(4242)).toEqual({ paneId: 'pane7', active: true });
      expect(events).toEqual([{ sessionId: id, active: true }]);
      await vi.advanceTimersByTimeAsync(1000);
      print('⠙ Thinking'); // still running: no second start
      await vi.advanceTimersByTimeAsync(2999);
      expect(events).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(events).toEqual([
        { sessionId: id, active: true },
        { sessionId: id, active: false },
      ]);
      expect(mod.agentPanes().get(4242)).toEqual({ paneId: 'pane7', active: false });
    } finally {
      pty.ptyEvents.off('activity', listener);
      pty.killPtySession(id);
    }
  });
});

describe('agentService - withPane', () => {
  const panes = new Map([
    [4242, { paneId: 'orch-abc', active: true }],
    [77, { paneId: 'work-def', active: false }],
  ]);

  it('an app (remote control) row whose pid runs in an Orkumo pane names that pane', () => {
    const row = { id: 'interactive-4242', kind: 'app', pid: 4242, displayState: 'idle' };
    expect(mod.withPane(row, panes)).toEqual({ ...row, paneId: 'orch-abc' });
  });

  it('an app row outside every pane has no pane', () => {
    const row = { id: 'interactive-9', kind: 'app', pid: 9, displayState: 'idle' };
    expect(mod.withPane(row, panes)).toEqual({ ...row, paneId: null });
  });

  it('a terminal row still takes its pane and activity', () => {
    const row = { id: 'interactive-77', kind: 'interactive', pid: 77, status: 'idle' };
    expect(mod.withPane(row, panes)).toMatchObject({
      paneId: 'work-def',
      displayState: 'interactive',
    });
  });

  it('background rows are left alone (their pane is the attach pane named after the job)', () => {
    const row = { id: 'ab12cd34', kind: 'background', pid: 4242 };
    expect(mod.withPane(row, panes)).toBe(row);
  });
});

describe('agentService - dispatch safety', () => {
  const { assertAllowedPath, sanitizeDispatchOptions } = mod;

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-allow-'));
  const project = path.join(root, 'project');
  const nested = path.join(project, 'packages', 'web');
  const outside = path.join(root, 'elsewhere');
  const link = path.join(project, 'escape');
  fs.mkdirSync(nested, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.symlinkSync(outside, link, 'dir');

  it('accepts the allowed directory itself and nested directories', () => {
    expect(assertAllowedPath(project, [project])).toBe(fs.realpathSync(project));
    expect(assertAllowedPath(nested, [project])).toBe(fs.realpathSync(nested));
  });

  it('rejects directories outside the allowlist, prefix look-alikes and symlink escapes', () => {
    expect(() => assertAllowedPath(outside, [project])).toThrow(/outside the configured/);
    fs.mkdirSync(`${project}-sibling`, { recursive: true });
    expect(() => assertAllowedPath(`${project}-sibling`, [project])).toThrow(/outside/);
    expect(() => assertAllowedPath(link, [project])).toThrow(/outside/);
    expect(() => assertAllowedPath(path.join(project, 'missing'), [project])).toThrow(
      /does not exist/
    );
  });

  it('refuses unsafe flags unless the server opted in', () => {
    const base = { prompt: 'do the thing', cwd: project };
    expect(() =>
      sanitizeDispatchOptions(
        { ...base, skipPermissions: true },
        { allowedDirs: [project], unsafeAllowed: false }
      )
    ).toThrow(/DEVORBIT_AGENTS_ALLOW_UNSAFE_FLAGS/);
    expect(() =>
      sanitizeDispatchOptions(
        { ...base, mcpConfigs: ['./mcp.json'] },
        { allowedDirs: [project], unsafeAllowed: false }
      )
    ).toThrow(/mcpConfigs/);
    expect(
      sanitizeDispatchOptions(
        { ...base, skipPermissions: true },
        { allowedDirs: [project], unsafeAllowed: true }
      ).skipPermissions
    ).toBe(true);
  });

  it('resolves cwd and --add-dir inside the allowlist and rejects the rest', () => {
    const safe = sanitizeDispatchOptions(
      { prompt: 'x', cwd: project, addDirs: ['packages/web'] },
      { allowedDirs: [project], unsafeAllowed: false }
    );
    expect(safe.cwd).toBe(fs.realpathSync(project));
    expect(safe.addDirs).toEqual([fs.realpathSync(nested)]);
    expect(() =>
      sanitizeDispatchOptions(
        { prompt: 'x', cwd: outside },
        { allowedDirs: [project], unsafeAllowed: false }
      )
    ).toThrow(/Working directory/);
    expect(() =>
      sanitizeDispatchOptions(
        { prompt: 'x', cwd: project, addDirs: [outside] },
        { allowedDirs: [project], unsafeAllowed: false }
      )
    ).toThrow(/--add-dir/);
    expect(() =>
      sanitizeDispatchOptions(
        { prompt: 'x', cwd: project },
        { allowedDirs: [], unsafeAllowed: false }
      )
    ).toThrow(/No project directories/);
  });

  it('does not open the home directory for background sessions', () => {
    const opts = { allowedDirs: [project], unsafeAllowed: false };
    expect(() => sanitizeDispatchOptions({ cwd: os.homedir() }, opts)).toThrow(/Working directory/);
  });

  it('requires a prompt unless the session starts idle', async () => {
    await expect(mod.dispatch({ cwd: project }, { allowedDirs: [project] })).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      mod.dispatch({ cwd: outside, idle: true }, { allowedDirs: [project] })
    ).rejects.toThrow(/Working directory/);
    // a short optional prompt passes the length check for idle sessions
    await expect(
      mod.dispatch({ cwd: outside, idle: true, prompt: 'hi' }, { allowedDirs: [project] })
    ).rejects.toThrow(/Working directory/);
  });

  it('rejects a prompt that the CLI would parse as a flag', async () => {
    await expect(
      mod.dispatch(
        { cwd: project, idle: true, prompt: '--dangerously-skip-permissions' },
        { allowedDirs: [project] }
      )
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('agentService - subscribe', () => {
  it('an unsubscribe called twice (SSE close + error) counts its client once', () => {
    // fake timers: the watcher's first refresh (claude agents) never runs in the test
    vi.useFakeTimers();
    try {
      const first = mod.subscribe();
      const second = mod.subscribe();
      expect(mod.getSubscriberCount()).toBe(2);
      first();
      first();
      expect(mod.getSubscriberCount()).toBe(1);
      second();
      expect(mod.getSubscriberCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('agentService - listSlashCommands', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'slash-'));
  const home = path.join(tmp, 'home');
  const repo = path.join(tmp, 'repo');
  const cwd = path.join(repo, 'pkg');
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const skill = (dir, name, extra = '') =>
    write(
      path.join(dir, name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: >\n  ${name} skill\n  more\n${extra}---\nbody\n`
    );

  skill(path.join(tmp, 'elsewhere'), 'linked');
  fs.mkdirSync(path.join(home, 'skills'), { recursive: true });
  fs.symlinkSync(path.join(tmp, 'elsewhere', 'linked'), path.join(home, 'skills', 'linked'));
  skill(path.join(home, 'skills'), 'hidden', 'user-invocable: false\n');
  skill(path.join(home, 'skills', 'synced', 'bucket'), 'pptx');
  write(path.join(home, 'commands', 'git', 'push.md'), '---\ndescription: Push it\n---\n');
  const on = path.join(tmp, 'plugins', 'on');
  const off = path.join(tmp, 'plugins', 'off');
  skill(path.join(on, 'skills'), 'goal-contract');
  write(path.join(on, 'commands', 'ship.md'), 'ship\n');
  skill(path.join(off, 'skills'), 'nope');
  write(
    path.join(home, 'plugins', 'installed_plugins.json'),
    JSON.stringify({
      version: 2,
      plugins: {
        'mw@m': [{ scope: 'user', installPath: on }],
        'off@m': [{ scope: 'user', installPath: off }],
      },
    })
  );
  write(
    path.join(home, 'settings.json'),
    JSON.stringify({ enabledPlugins: { 'mw@m': true, 'off@m': true } })
  );
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  write(
    path.join(repo, '.claude', 'settings.json'),
    JSON.stringify({ enabledPlugins: { 'off@m': false } })
  );
  skill(path.join(repo, '.claude', 'skills'), 'repo-skill');
  fs.mkdirSync(cwd, { recursive: true });

  it('follows symlinks, plugins, synced skills, nested commands and parent project dirs', async () => {
    const list = await mod.listSlashCommands(cwd, { claudeHome: home });
    const names = list.map((c) => c.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'linked',
        'pptx',
        'git:push',
        'mw:goal-contract',
        'mw:ship',
        'repo-skill',
      ])
    );
    expect(names).not.toContain('hidden');
    expect(names).not.toContain('off:nope');
    expect(list.find((c) => c.name === 'linked').description).toBe('linked skill more');
    expect(list.find((c) => c.name === 'mw:goal-contract').source).toBe('plugin');
  });

  it('reads skill and command paths from the plugin manifest like Claude Code', async () => {
    const pHome = path.join(tmp, 'manifest-home');
    const mp = path.join(tmp, 'plugins', 'mp');
    // `skills` adds to the default scan: nested group folders, a container dir and a skill dir
    skill(path.join(mp, 'skills', 'engineering'), 'retro', 'disable-model-invocation: true\n');
    skill(path.join(mp, 'skills'), 'flat');
    skill(path.join(mp, 'extra'), 'more');
    // `commands` replaces the default `commands/` scan
    write(path.join(mp, 'commands', 'ignored.md'), 'x\n');
    write(path.join(mp, 'slash-commands', 'status.md'), '---\ndescription: Status\n---\n');
    write(
      path.join(mp, '.claude-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'mp',
        skills: ['./skills/engineering/retro', './extra/'],
        commands: ['./slash-commands/'],
      })
    );
    const mapped = path.join(tmp, 'plugins', 'mapped');
    write(
      path.join(mapped, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ commands: { about: { content: 'About', description: 'About it' } } })
    );
    write(
      path.join(pHome, 'plugins', 'installed_plugins.json'),
      JSON.stringify({
        plugins: {
          'mp@m': [{ installPath: mp }],
          'mapped@m': [{ installPath: mapped }],
        },
      })
    );
    write(
      path.join(pHome, 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'mp@m': true, 'mapped@m': true } })
    );
    const list = await mod.listSlashCommands(null, { claudeHome: pHome });
    const names = list.map((c) => c.name);
    expect(names).toEqual(
      expect.arrayContaining(['mp:retro', 'mp:flat', 'mp:more', 'mp:status', 'mapped:about'])
    );
    expect(names).not.toContain('mp:ignored');
    expect(list.find((c) => c.name === 'mapped:about').description).toBe('About it');
    const omp = (await mod.listClaudeSkills(null, { claudeHome: pHome })).map((c) => c.name);
    expect(omp).toEqual(expect.arrayContaining(['retro', 'flat', 'more']));
  });

  it('skips manifest paths that escape the plugin root or do not exist', async () => {
    const eHome = path.join(tmp, 'escape-home');
    const ep = path.join(tmp, 'plugins', 'ep');
    const outside = path.join(tmp, 'outside');
    skill(path.join(outside, 'skills'), 'stolen');
    write(path.join(outside, 'stolen.md'), 'x\n');
    // `../outside.md` from the plugin root: exists, so only the traversal check can reject it
    write(path.join(tmp, 'plugins', 'outside.md'), 'x\n');
    fs.mkdirSync(ep, { recursive: true });
    // lexically inside, really outside
    fs.symlinkSync(path.join(outside, 'skills'), path.join(ep, 'linked'));
    // contained dirs whose files link outside
    fs.mkdirSync(path.join(ep, 'extra'), { recursive: true });
    fs.symlinkSync(
      path.join(outside, 'skills', 'stolen', 'SKILL.md'),
      path.join(ep, 'extra', 'SKILL.md')
    );
    const ep2 = path.join(tmp, 'plugins', 'ep2');
    fs.mkdirSync(path.join(ep2, 'cmd'), { recursive: true });
    fs.symlinkSync(path.join(outside, 'stolen.md'), path.join(ep2, 'cmd', 'stolen.md'));
    write(path.join(ep2, 'cmd', 'own.md'), 'own\n');
    write(path.join(ep2, '.claude-plugin', 'plugin.json'), JSON.stringify({ commands: ['./cmd'] }));
    write(path.join(ep, 'hidden.md'), '---\nuser-invocable: false\n---\n');
    write(path.join(ep, 'real.md'), '---\ndescription: From file\n---\n');
    write(
      path.join(ep, '.claude-plugin', 'plugin.json'),
      JSON.stringify({
        skills: ['./linked', './extra'],
        commands: {
          ghost: { source: './missing.md' },
          escape: { source: '../outside.md' },
          hidden: { source: './hidden.md' },
          real: { source: './real.md' },
          both: { source: './real.md', content: 'x' },
          inline: { content: 'Inline' },
        },
      })
    );
    write(
      path.join(eHome, 'plugins', 'installed_plugins.json'),
      JSON.stringify({
        plugins: { 'ep@m': [{ installPath: ep }], 'ep2@m': [{ installPath: ep2 }] },
      })
    );
    write(
      path.join(eHome, 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'ep@m': true, 'ep2@m': true } })
    );
    const list = await mod.listSlashCommands(null, { claudeHome: eHome });
    const names = list.filter((c) => c.source === 'plugin').map((c) => c.name);
    expect(names.sort()).toEqual(['ep2:own', 'ep:inline', 'ep:real']);
    const omp = (await mod.listClaudeSkills(null, { claudeHome: eHome })).map((c) => c.name);
    expect(omp).not.toContain('stolen');
    expect(list.find((c) => c.name === 'ep:real').description).toBe('From file');
  });

  it('lists the Claude skills omp sees, un-namespaced', async () => {
    const names = (await mod.listClaudeSkills(cwd, { claudeHome: home })).map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(['linked', 'goal-contract']));
    expect(names).not.toContain('nope');
  });
});
