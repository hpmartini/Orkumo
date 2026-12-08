import { describe, it, expect, vi } from 'vitest';
import { startPaneAgent } from '../server/services/paneAgentStart.js';

const deps = (over = {}) => ({
  openAgentPty: vi.fn().mockResolvedValue({ success: true }),
  killPanePtys: vi.fn(),
  resolveBinary: vi.fn(() => '/bin/omp'),
  ompArgs: vi.fn(() => ['--config', '/tmp/overlay.yml']),
  findOmpSession: vi.fn().mockResolvedValue(null),
  waitMs: 200,
  pollMs: 10,
  ...over,
});

describe('startPaneAgent', () => {
  it('starts Claude Code with a session id it knows up front and the prompt as first message', async () => {
    const d = deps();
    const agent = await startPaneAgent(
      {
        harness: 'claude',
        paneId: 'work-1',
        prompt: '--settings={"hooks":{}}',
        cwd: '/home/me',
        model: 'opus',
      },
      d
    );
    const [ptyId, cwd, , , options] = d.openAgentPty.mock.calls[0];
    expect(ptyId).toMatch(new RegExp(`^agent-${agent.paneId}-\\d+$`));
    expect(agent.paneId).toBe('work-1');
    expect(cwd).toBe('/home/me');
    // an argument array without a shell, and `--` before the prompt: an option-shaped prompt
    // stays the first message instead of configuring Claude Code
    expect(options).toMatchObject({
      command: 'claude',
      args: ['--session-id', agent.sessionId, '--model', 'opus', '--', '--settings={"hooks":{}}'],
      detachOnClose: true,
    });
  });

  it('waits for omp to name its session, then returns it', async () => {
    const findOmpSession = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValue('01a1c095-7edd-72eb-9c97-4afdcd01f56e');
    const d = deps({ findOmpSession });
    const agent = await startPaneAgent(
      { harness: 'omp', paneId: 'work-2', prompt: 'hi', cwd: '/h' },
      d
    );
    expect(agent.sessionId).toBe('01a1c095-7edd-72eb-9c97-4afdcd01f56e');
    expect(findOmpSession).toHaveBeenCalledWith(agent.paneId);
    expect(d.openAgentPty.mock.calls[0][4].args).toEqual([
      '--config',
      '/tmp/overlay.yml',
      '--',
      'hi',
    ]);
  });

  it('stops an omp agent that never reports a session', async () => {
    const d = deps();
    await expect(
      startPaneAgent({ harness: 'omp', paneId: 'work-2', prompt: 'hi', cwd: '/h' }, d)
    ).rejects.toThrow(/no session/);
    expect(d.killPanePtys).toHaveBeenCalledWith('work-2');
  });

  it('refuses harnesses whose session id is not known at start', async () => {
    const d = deps();
    await expect(
      startPaneAgent({ harness: 'codex', paneId: 'work-3', prompt: 'hi', cwd: '/h' }, d)
    ).rejects.toMatchObject({ status: 400 });
    expect(d.openAgentPty).not.toHaveBeenCalled();
  });
});
