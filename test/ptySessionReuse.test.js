import { describe, it, expect, vi } from 'vitest';

// Fake holders: record writes and let the test fire onExit by hand
const spawned = vi.hoisted(() => []);
vi.mock('../server/services/heldPty.js', () => {
  let nextPid = 1000;
  return {
    heldPtySockets: () => [],
    removeStaleSocket: () => {},
    connectHeldPty: async () => null,
    spawnHeldPty: async (spec) => {
      const p = {
        pid: nextPid++,
        hello: { id: spec.id, kind: spec.kind, cwd: spec.cwd, file: spec.file, backlog: '' },
        writes: [],
        killed: false,
        exit: null,
        start() {},
        write(data) {
          this.writes.push(data);
        },
        kill() {
          this.killed = true;
        },
        onData() {},
        onExit(cb) {
          this.exit = cb;
        },
      };
      spawned.push(p);
      return p;
    },
  };
});

const { openTerminalPty, writeToPty, killPtySession, ptyEvents } =
  await import('../server/services/ptyService.js');

const SHELL = 'shell:1:/tmp';

describe('terminal reuse (a shell pane reconnects with its stable id)', () => {
  it('reattaches to the running shell instead of starting a second one', async () => {
    const first = await openTerminalPty(SHELL, '/tmp');
    const second = await openTerminalPty(SHELL, '/tmp');
    expect(second).toMatchObject({ reattached: true, pid: first.pid });
    expect(spawned).toHaveLength(1);
    expect(killPtySession(SHELL, first.pid)).toBe(true);
  });

  it('a stale socket of an ended shell does not end its successor', async () => {
    const exits = [];
    ptyEvents.on('exit', (e) => exits.push(e));
    const first = await openTerminalPty(SHELL, '/tmp');
    spawned.at(-1).exit({ exitCode: 0, signal: 0 });
    const second = await openTerminalPty(SHELL, '/tmp');
    expect(second.reattached).toBe(false);
    expect(second.pid).not.toBe(first.pid);

    // the old socket's delayed end names the old pid
    expect(killPtySession(SHELL, first.pid)).toBe(false);
    expect(writeToPty(SHELL, 'ls\r')).toBe(true);
    expect(spawned.at(-1).writes).toEqual(['ls\r']);
    expect(exits).toHaveLength(1);
    expect(killPtySession(SHELL, second.pid)).toBe(true);
    expect(spawned.at(-1).killed).toBe(true);
  });

  it('two sockets opening the same shell at once share one holder (two windows)', async () => {
    const before = spawned.length;
    const [a, b] = await Promise.all([
      openTerminalPty(SHELL, '/tmp'),
      openTerminalPty(SHELL, '/tmp'),
    ]);
    expect(spawned.length - before).toBe(1);
    expect(b.pid).toBe(a.pid);
    expect(killPtySession(SHELL, a.pid)).toBe(true);
  });

  it('a terminal url naming an agent id gets no holder of its own', async () => {
    const { openAgentPty } = await import('../server/services/ptyService.js');
    const agent = await openAgentPty('agent-p9-1', '/tmp', 80, 24, { command: 'claude' });
    const before = spawned.length;
    expect(await openTerminalPty('agent-p9-1', '/tmp')).toMatchObject({ success: false });
    expect(spawned.length).toBe(before);
    expect(killPtySession('agent-p9-1', agent.pid)).toBe(true);
  });
});
