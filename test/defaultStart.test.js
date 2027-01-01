import { afterAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orkumo-start-')));
process.env.DEVORBIT_DATA_PATH = DATA;
const { assertAllowedPath, defaultStart, getAllowedDirectories } =
  await import('../server/services/agentService.js');
afterAll(() => fs.rmSync(DATA, { recursive: true, force: true }));

describe('defaultStart (A-164)', () => {
  it('a home the server would refuse is no default: the start goes to the chats folder', () => {
    const home = path.join(DATA, 'home');
    fs.mkdirSync(home);
    const start = defaultStart(home);
    expect(start).toEqual({ cwd: path.join(DATA, 'chats'), homeAllowed: false });
    expect(assertAllowedPath(start.cwd, getAllowedDirectories())).toBe(start.cwd);
  });

  it('an allowed home stays the default', () => {
    const home = path.join(DATA, 'chats', 'home');
    fs.mkdirSync(home, { recursive: true });
    expect(defaultStart(home)).toEqual({ cwd: home, homeAllowed: true });
  });
});
