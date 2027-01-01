import { describe, it, expect, vi, beforeEach } from 'vitest';

// A-164: "Stop" on a background job whose tab is open. The view (`claude attach`) used to end with the
// job, attach again a second later and so start the job anew.
const calls = [];
process.env.CLAUDE_CLI_PATH = '/bin/sh'; // any executable: execFile is mocked
vi.mock('../server/services/ptyService.js', async (importOriginal) => ({
  ...(await importOriginal()),
  killPanePtys: (id) => calls.push(`view ${id}`),
}));
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal();
  const execFile = (_cmd, args, _opts, cb) => {
    calls.push(args.join(' '));
    cb(null, 'stopped', '');
  };
  return { ...actual, default: { ...actual, execFile }, execFile };
});
const { stopSession } = await import('../server/services/agentService.js');

beforeEach(() => void (calls.length = 0));

describe('stopSession', () => {
  it('ends the open view of the job on purpose before it stops the job', async () => {
    await stopSession('7018de09');
    expect(calls.slice(0, 2)).toEqual(['view 7018de09', 'stop 7018de09']);
  });
});
