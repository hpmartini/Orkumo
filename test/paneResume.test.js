import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Reboot resume: the panes' sessions survive in the data dir; no PTY runs here
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-resume-'));
process.env.DEVORBIT_DATA_PATH = data;

const { withResumablePanes, forgetPane } = await import('../server/services/paneResume.js');
const { ptyEvents } = await import('../server/services/ptyService.js');

const claudeRow = {
  kind: 'interactive',
  id: 'interactive-1',
  sessionId: 'S1',
  paneId: 'p1',
  pid: 11,
  cwd: '/w/a',
  name: 'a',
};
const ompEnded = {
  kind: 'interactive',
  id: 'omp-O1',
  sessionId: 'O1',
  ptyCommand: 'omp',
  ptyArgs: ['-r', 'O1'],
  paneId: null,
  pid: null,
  cwd: '/w/b',
};
const stored = () => JSON.parse(fs.readFileSync(path.join(data, 'pane-sessions.json'), 'utf8'));

describe('pane resume after a reboot', () => {
  it('records running panes and brings a dead one back as a row that resumes its session', () => {
    const live = new Set(['p1', 'p2']);
    withResumablePanes([claudeRow, { ...ompEnded, paneId: 'p2', pid: 22 }], live);
    expect(stored()).toEqual({
      p1: { harness: 'claude', sessionId: 'S1', cwd: '/w/a', name: 'a' },
      p2: { harness: 'omp', sessionId: 'O1', cwd: '/w/b' },
    });

    // after the reboot: nothing runs, Claude lists no row, omp lists its session as ended
    const rows = withResumablePanes([ompEnded], new Set());
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: 'omp-O1', paneId: 'p2', ptyArgs: ['-r', 'O1'] });
    expect(rows[1]).toMatchObject({
      paneId: 'p1',
      sessionId: 'S1',
      kind: 'interactive',
      ptyArgs: ['--resume', 'S1'],
      pid: null,
    });
  });

  it('follows the session id a pane runs now (/clear, handoff + reset)', () => {
    withResumablePanes([{ ...claudeRow, sessionId: 'S2' }], new Set(['p1']));
    expect(stored().p1.sessionId).toBe('S2');
  });

  it('a holder that died reports no exit code: the pane stays; an agent that exits 0 or is stopped leaves', () => {
    ptyEvents.emit('exit', { sessionId: 'agent-p1-1', exitCode: null, signal: null });
    expect(stored()).toHaveProperty('p1');
    ptyEvents.emit('exit', { sessionId: 'agent-p1-1', exitCode: 0, signal: 0 });
    expect(stored()).not.toHaveProperty('p1');
    forgetPane('p2');
    expect(stored()).toEqual({});
    expect(withResumablePanes([], new Set())).toEqual([]);
  });
});
