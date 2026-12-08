import { describe, it, expect, vi } from 'vitest';
import { startPaneAgent } from '../server/services/paneAgentStart.js';

const deps = () => ({ openAgentPty: vi.fn().mockResolvedValue({ success: true }) });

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

  it('refuses every other harness', async () => {
    for (const harness of ['omp', 'codex']) {
      const d = deps();
      await expect(
        startPaneAgent({ harness, paneId: 'work-3', prompt: 'hi', cwd: '/h' }, d)
      ).rejects.toMatchObject({ status: 400 });
      expect(d.openAgentPty).not.toHaveBeenCalled();
    }
  });

  it('reports a pane that did not start', async () => {
    const d = { openAgentPty: vi.fn().mockResolvedValue({ success: false, error: 'no pty' }) };
    await expect(
      startPaneAgent({ harness: 'claude', paneId: 'work-4', prompt: 'hi', cwd: '/h' }, d)
    ).rejects.toMatchObject({ status: 500, message: 'no pty' });
  });
});
