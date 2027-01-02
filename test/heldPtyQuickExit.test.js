import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import { spawnHeldPty } from '../server/services/heldPty.js';

// A command that ends before the server connects takes its log along. Found in the Linux CI.
describe('a held command that ends at once', () => {
  it('names the exit code when its log is gone already', async () => {
    const read = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation((file, ...rest) => {
      if (String(file).endsWith('.log'))
        throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
      return read(file, ...rest);
    });
    const spec = { id: `quick-${process.pid}`, kind: 'terminal', file: '/nonexistent/tool' };
    await expect(
      spawnHeldPty({ ...spec, args: [], cwd: '/nonexistent', cols: 80, rows: 24, env: {} })
    ).rejects.toThrow(/PTY holder exited with code/);
    vi.restoreAllMocks();
  }, 20_000);
});
