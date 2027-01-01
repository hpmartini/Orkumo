import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Reboot resume: the panes' sessions survive in the data dir; no PTY runs here
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-resume-'));
process.env.DEVORBIT_DATA_PATH = data;

const { withResumablePanes, forgetSession, isPaneEnded } =
  await import('../server/services/paneResume.js');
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
    withResumablePanes([claudeRow, { ...ompEnded, paneId: 'p2', pid: 22 }], new Set(['p1', 'p2']));
    expect(stored()).toEqual({
      p1: { id: 'interactive-1', harness: 'claude', sessionId: 'S1', cwd: '/w/a', name: 'a' },
      p2: { id: 'omp-O1', harness: 'omp', sessionId: 'O1', cwd: '/w/b' },
    });

    // after the reboot: nothing runs, Claude lists no row, omp lists its session as ended
    const rows = withResumablePanes([ompEnded], new Set());
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: 'omp-O1', paneId: 'p2', ptyArgs: ['-r', 'O1'] });
    expect(rows[1]).toMatchObject({
      id: 'interactive-1',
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

  it('records no pane whose agent was ended meanwhile (a listing begun before a Stop)', () => {
    withResumablePanes([{ ...claudeRow, paneId: 'p3' }], new Set(['p1']));
    expect(stored()).not.toHaveProperty('p3');
  });

  it('a holder that died or a SIGTERM (143) keeps the pane; exit 0, Stop and remove end it', () => {
    ptyEvents.emit('exit', {
      sessionId: 'agent-p1-1',
      exitCode: null,
      signal: null,
      kind: 'agent',
    });
    ptyEvents.emit('exit', { sessionId: 'agent-p1-1', exitCode: 143, signal: 0, kind: 'agent' });
    // a `claude attach` view in the pane that exits 0 is no agent of it
    ptyEvents.emit('exit', { sessionId: 'agent-p1-2', exitCode: 0, signal: 0, kind: 'terminal' });
    expect(stored()).toHaveProperty('p1');
    ptyEvents.emit('exit', { sessionId: 'agent-p1-1', exitCode: 0, signal: 0, kind: 'agent' });
    expect(stored()).not.toHaveProperty('p1');

    withResumablePanes([claudeRow], new Set(['p1']));
    ptyEvents.emit('pane-ended', 'p1');
    expect(stored()).not.toHaveProperty('p1');

    forgetSession('omp-O1');
    expect(stored()).toEqual({});
  });

  it('a pane stopped on purpose is not recorded again while its PTY still exits', () => {
    withResumablePanes([claudeRow], new Set(['p1']));
    forgetSession('interactive-1');
    // a listing taken after the stop, before the PTY exited: the pane still looks live
    withResumablePanes([claudeRow], new Set(['p1']));
    expect(stored()).not.toHaveProperty('p1');
    // the PTY is gone; a new agent in the pane is recorded again
    withResumablePanes([], new Set());
    withResumablePanes([claudeRow], new Set(['p1']));
    expect(stored()).toHaveProperty('p1');
    ptyEvents.emit('pane-ended', 'p1');
    withResumablePanes([], new Set());
    expect(withResumablePanes([], new Set())).toEqual([]);
  });

  it('an open pane learns whether its agent was stopped; a failed stop keeps it resumable', () => {
    const row = { ...claudeRow, id: 'omp-s', paneId: 'p8', pid: 80, sessionId: 'S8' };
    const live = new Set(['p8']);
    withResumablePanes([row], live);
    expect(isPaneEnded('p8')).toBe(false);
    const undo = forgetSession('omp-s');
    expect(isPaneEnded('p8')).toBe(true);
    undo();
    expect(isPaneEnded('p8')).toBe(false);
    withResumablePanes([row], live);
    expect(withResumablePanes([], new Set()).some((r) => r.paneId === 'p8')).toBe(true);
    ptyEvents.emit('pane-ended', 'p8');
  });

  it('a stopped pane is still known as stopped after a listing, until an agent starts in it', () => {
    ptyEvents.emit('pane-ended', 'p9');
    withResumablePanes([], new Set());
    withResumablePanes([], new Set());
    expect(isPaneEnded('p9')).toBe(true);
    ptyEvents.emit('pane-started', 'p9');
    expect(isPaneEnded('p9')).toBe(false);
  });

  it('reports a session change of a Claude pane once (/clear), not omp or a first record', () => {
    const moved = [];
    const on = (e) => moved.push(e);
    ptyEvents.on('pane-session-moved', on);
    try {
      withResumablePanes([{ ...claudeRow, paneId: 'p9', sessionId: 'A1' }], new Set(['p9']));
      withResumablePanes([{ ...claudeRow, paneId: 'p9', sessionId: 'B1' }], new Set(['p9']));
      withResumablePanes([{ ...claudeRow, paneId: 'p9', sessionId: 'B1' }], new Set(['p9']));
      expect(moved).toEqual([{ from: 'A1', to: 'B1' }]);
      const omp = { ...ompEnded, paneId: 'p8', pid: 5 };
      withResumablePanes([omp], new Set(['p8']));
      withResumablePanes([{ ...omp, sessionId: 'O2' }], new Set(['p8']));
      expect(moved).toHaveLength(1);
    } finally {
      ptyEvents.off('pane-session-moved', on);
      ptyEvents.emit('pane-ended', 'p9');
      ptyEvents.emit('pane-ended', 'p8');
    }
  });

  it('reports no session change when another process runs in the pane (a new claude)', () => {
    const moved = [];
    const on = (e) => moved.push(e);
    const row = (pid, sessionId) => ({ ...claudeRow, paneId: 'p7', pid, sessionId });
    ptyEvents.on('pane-session-moved', on);
    try {
      withResumablePanes([row(70, 'A1')], new Set(['p7']));
      withResumablePanes([row(71, 'B1')], new Set(['p7']));
      expect(moved).toEqual([]);
      withResumablePanes([row(71, 'C1')], new Set(['p7']));
      expect(moved).toEqual([{ from: 'B1', to: 'C1' }]);
    } finally {
      ptyEvents.off('pane-session-moved', on);
      ptyEvents.emit('pane-ended', 'p7');
    }
  });

  it('reports the session changes of a background job, also one from before this server', () => {
    const moved = [];
    const on = (e) => moved.push(e);
    const job = (...sessionIds) => ({
      kind: 'background',
      id: 'aaaa1111',
      sessionId: sessionIds[0],
      sessionIds,
    });
    ptyEvents.on('pane-session-moved', on);
    try {
      withResumablePanes([job('aaaa1111-first')], new Set());
      expect(moved).toEqual([]);
      withResumablePanes([job('second', 'aaaa1111-first')], new Set());
      withResumablePanes([job('second', 'aaaa1111-first')], new Set());
      withResumablePanes([job('third', 'aaaa1111-first')], new Set());
      expect(moved).toEqual([
        { from: 'aaaa1111-first', to: 'second' },
        { from: 'second', to: 'third' },
      ]);
      // first seen after its /clear: only the job's original session is known
      withResumablePanes([{ ...job('later', 'bbbb2222-first'), id: 'bbbb2222' }], new Set());
      expect(moved[2]).toEqual({ from: 'bbbb2222-first', to: 'later' });
    } finally {
      ptyEvents.off('pane-session-moved', on);
    }
  });
});
