import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';

const execFile = vi.fn((...a) => a.at(-1)?.(null, '', ''));
vi.mock('child_process', async (orig) => {
  const actual = await orig();
  return { ...actual, default: { ...actual, execFile }, execFile };
});

// more requests than one minute allows a user
vi.mock('express-rate-limit', () => ({ default: () => (_req, _res, next) => next() }));

const {
  default: router,
  resolveOpenTarget,
  projectFolder,
} = await import('../server/services/fileOpenRoutes.js');
const remoteAccess = await import('../server/services/remoteAccess.js');

let dir;
let server;
let base;
const platform = process.platform;
const isMac = platform === 'darwin';

beforeAll(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fileopen-')));
  fs.writeFileSync(path.join(dir, 'report.pdf'), 'x');
  fs.writeFileSync(path.join(dir, 'run.command'), 'echo hi');
  fs.writeFileSync(path.join(dir, 'tool'), '#!/bin/sh');
  fs.chmodSync(path.join(dir, 'tool'), 0o755);
  fs.mkdirSync(path.join(dir, 'Evil.app'));
  fs.symlinkSync(path.join(dir, 'Evil.app'), path.join(dir, 'innocent.pdf'));
  fs.mkdirSync(path.join(dir, 'folder'));
  fs.mkdirSync(path.join(dir, 'Helper.xpc'));
  fs.writeFileSync(path.join(dir, 'notes.py'), 'print(1)');
  for (const name of ['deploy.sh', 'script.scpt', 'binary', 'page.html', 'Übersicht für März.md'])
    fs.writeFileSync(path.join(dir, name), 'x');
  // Finder alias (bookmark) named like a PDF; `open` would follow it to its target
  fs.writeFileSync(path.join(dir, 'alias.pdf'), Buffer.from('book\0\0\0\0mark\0\0\0\0', 'latin1'));
  // classic alias: plain data fork, target in the resource fork (only macOS has ..namedfork)
  if (isMac) {
    fs.writeFileSync(path.join(dir, 'classic.pdf'), '%PDF');
    fs.writeFileSync(path.join(dir, 'classic.pdf', '..namedfork', 'rsrc'), 'alis');
  }
  // a git project with a source file one level down
  fs.mkdirSync(path.join(dir, 'proj', '.git'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'proj', 'src'));
  fs.writeFileSync(path.join(dir, 'proj', 'src', 'app.ts'), 'x');
  const app = express();
  // same order as server/index.js: token check before the route
  app.use(remoteAccess.requireRemoteToken);
  app.use(express.json());
  app.use('/api/files', router);
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api/files/open`;
  Object.defineProperty(process, 'platform', { value: 'darwin' });
});

afterAll(() => {
  server?.close();
  fs.rmSync(dir, { recursive: true, force: true });
  Object.defineProperty(process, 'platform', { value: platform });
});

beforeEach(() => execFile.mockClear());

const post = (body, headers = {}, url = base) =>
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

describe('POST /api/files/open', () => {
  it('opens a file with open <path>', async () => {
    const res = await post({ path: path.join(dir, 'report.pdf') });
    expect(res.status).toBe(200);
    expect((await res.json()).action).toBe('opened');
    expect(execFile.mock.calls[0].slice(0, 2)).toEqual(['open', [path.join(dir, 'report.pdf')]]);
  });

  it('opens a name with umlauts and spaces in its default program', async () => {
    const name = 'Übersicht für März.md';
    expect((await (await post({ path: name, cwd: dir })).json()).action).toBe('opened');
    expect(execFile.mock.calls[0].slice(0, 2)).toEqual(['open', [path.join(dir, name)]]);
  });

  it('opens a folder', async () => {
    const res = await post({ path: 'folder', cwd: dir });
    expect(res.status).toBe(200);
    expect(execFile.mock.calls[0][1]).toEqual([path.join(dir, 'folder')]);
  });

  it.each([
    'run.command',
    'tool',
    'Evil.app',
    'innocent.pdf',
    'Helper.xpc',
    'notes.py',
    'deploy.sh',
    'script.scpt',
    'binary',
    'page.html',
    'alias.pdf',
    ...(isMac ? ['classic.pdf'] : []),
  ])('reveals launchable %s in Finder instead of opening it', async (name) => {
    const res = await post({ path: `./${name}`, cwd: dir });
    expect(res.status).toBe(200);
    expect((await res.json()).action).toBe('revealed');
    expect(execFile.mock.calls[0][1][0]).toBe('-R');
  });

  it('reveals even a plain document in Finder on request', async () => {
    const res = await post({ path: path.join(dir, 'report.pdf'), reveal: true });
    expect((await res.json()).action).toBe('revealed');
    expect(execFile.mock.calls[0][1]).toEqual(['-R', path.join(dir, 'report.pdf')]);
  });

  it('rejects a missing file with 404 and runs nothing', async () => {
    const res = await post({ path: path.join(dir, 'nope.pdf') });
    expect(res.status).toBe(404);
    expect(execFile).not.toHaveBeenCalled();
  });

  it('rejects a relative path without a valid cwd', async () => {
    expect((await post({ path: 'report.pdf' })).status).toBe(400);
    expect((await post({ path: 'report.pdf', cwd: 'rel/dir' })).status).toBe(400);
    expect(execFile).not.toHaveBeenCalled();
  });

  it('never opens a file outside home and temp, only shows it in Finder', async () => {
    const hosts = fs.realpathSync('/etc/hosts');
    for (const p of ['/etc/hosts', `${dir}${'/..'.repeat(20)}/etc/hosts`]) {
      execFile.mockClear();
      expect((await (await post({ path: p, line: 3 })).json()).action).toBe('revealed');
      expect(execFile.mock.calls.map((c) => c.slice(0, 2))).toEqual([['open', ['-R', hosts]]]);
    }
  });

  it('of several readings of a path with spaces the first that exists opens', async () => {
    const plan = path.join(dir, 'Mein Plan 2.pdf');
    fs.writeFileSync(plan, 'x');
    const res = await post({
      path: path.join(dir, 'Mein'),
      candidates: [
        { path: `${plan} und mehr` },
        { path: `${plan}` },
        { path: path.join(dir, 'report.pdf') },
      ],
    });
    expect((await res.json()).action).toBe('opened');
    expect(execFile.mock.calls[0].slice(0, 2)).toEqual(['open', [plan]]);
  });

  it('a reading is checked like the path itself: something launchable is only shown', async () => {
    const run = path.join(dir, 'run.command');
    const res = await post({ path: path.join(dir, 'nope'), candidates: [{ path: run }] });
    expect((await res.json()).action).toBe('revealed');
    expect(execFile.mock.calls[0].slice(0, 2)).toEqual(['open', ['-R', run]]);
  });

  it('no reading exists: 404 names the plain one', async () => {
    const missing = path.join(dir, 'weg');
    const res = await post({ path: missing, candidates: [{ path: `${missing} a.pdf` }] });
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe(`File not found: ${missing}`);
  });

  it('a line: through VS Code where that is the default program, else a plain open', async () => {
    const file = path.join(dir, 'proj', 'src', 'app.js');
    fs.writeFileSync(file, 'x');
    const answer = (app) =>
      execFile.mockImplementation((cmd, ...a) =>
        a.at(-1)(null, cmd === 'osascript' ? app : '', '')
      );
    try {
      answer('/Applications/Visual Studio Code.app\n');
      let res = await post({ path: file, line: 12, col: 3, cwd: path.dirname(file) });
      expect((await res.json()).action).toBe('editor');
      const [asked, opened] = execFile.mock.calls;
      // the path is an argument of the fixed script, never part of it
      expect(asked[1].at(-1)).toBe(file);
      expect(asked[1].slice(0, 3)).toEqual(['-l', 'JavaScript', '-e']);
      expect(opened[0]).toMatch(/(^|\/)code$/);
      expect(opened[1]).toEqual([path.join(dir, 'proj'), '-g', `${file}:12:3`]);
      execFile.mockClear();
      answer('/Applications/Xcode.app\n');
      res = await post({ path: file, line: 12 });
      expect((await res.json()).action).toBe('opened');
      expect(execFile.mock.calls.at(-1).slice(0, 2)).toEqual(['open', [file]]);
    } finally {
      execFile.mockImplementation((...a) => a.at(-1)?.(null, '', ''));
    }
  });

  it('a path swapped while the default program is asked for is checked again', async () => {
    const file = path.join(dir, 'swap.js');
    fs.writeFileSync(file, 'x');
    execFile.mockImplementation((cmd, ...a) => {
      if (cmd === 'osascript') {
        fs.rmSync(file);
        fs.symlinkSync(path.join(dir, 'run.command'), file);
      }
      a.at(-1)(null, '', '');
    });
    try {
      const res = await post({ path: file, line: 3 });
      expect((await res.json()).action).toBe('revealed');
      expect(execFile.mock.calls.at(-1).slice(0, 2)).toEqual([
        'open',
        ['-R', path.join(dir, 'run.command')],
      ]);
    } finally {
      execFile.mockImplementation((...a) => a.at(-1)?.(null, '', ''));
      fs.rmSync(file);
    }
  });

  it('TypeScript goes to the editor, not to the video player macOS has for .ts', async () => {
    const file = path.join(dir, 'proj', 'src', 'app.ts');
    const app = path.join(dir, 'Visual Studio Code.app');
    const cli = path.join(app, 'Contents', 'Resources', 'app', 'bin', 'code');
    fs.mkdirSync(path.dirname(cli), { recursive: true });
    fs.writeFileSync(cli, '');
    const before = process.env.VSCODE_PATH;
    try {
      process.env.VSCODE_PATH = app;
      const says = (program) =>
        execFile.mockImplementationOnce((...a) => a.at(-1)(null, `${program}\n`, ''));
      const ran = () => execFile.mock.calls.at(-1).slice(0, 2);
      for (const player of ['/Applications/VLC.app', '/Applications/IINA.app', '']) {
        says(player);
        await post({ path: file });
        expect(ran()).toEqual([cli, [file]]);
      }
      // an editor chosen for .ts is the reader's choice, VS Code installed or not
      says('/Applications/Xcode.app');
      await post({ path: file });
      expect(ran()).toEqual(['open', [file]]);
      process.env.VSCODE_PATH = path.join(dir, 'not-installed.app');
      says('/Applications/VLC.app');
      await post({ path: file });
      expect(ran()).toEqual(['open', ['-t', file]]);
      // a real transport stream keeps its player
      const video = path.join(dir, 'clip.ts');
      fs.writeFileSync(video, Buffer.from([0x47, 0x40, 0x00, 0x10, 0x00]));
      execFile.mockClear();
      await post({ path: video });
      expect(execFile.mock.calls[0].slice(0, 2)).toEqual(['open', [video]]);
    } finally {
      if (before === undefined) delete process.env.VSCODE_PATH;
      else process.env.VSCODE_PATH = before;
    }
  });

  it('rejects option-like and malformed input', async () => {
    expect((await post({ path: '-a', cwd: dir })).status).toBe(404);
    expect((await post({ path: 42 })).status).toBe(400);
    expect((await post({ path: 'a\0b', cwd: dir })).status).toBe(400);
    expect(execFile).not.toHaveBeenCalled();
  });

  it('refuses cross-origin requests', async () => {
    const res = await post(
      { path: path.join(dir, 'report.pdf') },
      { Origin: 'https://evil.example' }
    );
    expect(res.status).toBe(403);
    expect(execFile).not.toHaveBeenCalled();
  });
});

describe('POST /api/files/open-in-editor', () => {
  const editor = (body) => post(body, {}, `${base}-in-editor`);

  it('opens the file at line:col in the window of the session’s git project', async () => {
    const res = await editor({
      path: 'app.ts',
      cwd: path.join(dir, 'proj', 'src'),
      line: 12,
      col: 3,
    });
    expect(res.status).toBe(200);
    expect((await res.json()).action).toBe('editor');
    const [cli, args] = execFile.mock.calls[0];
    expect(cli).toMatch(/(^|\/)code$/);
    expect(args).toEqual([
      path.join(dir, 'proj'),
      '-g',
      `${path.join(dir, 'proj', 'src', 'app.ts')}:12:3`,
    ]);
  });

  it('opens even launchable files in the editor, never in their app', async () => {
    const res = await editor({ path: path.join(dir, 'run.command') });
    expect(res.status).toBe(200);
    expect(execFile.mock.calls[0][1]).toEqual([path.join(dir, 'run.command')]);
  });

  it('keeps folders in Finder', async () => {
    const res = await editor({ path: 'folder', cwd: dir });
    expect((await res.json()).action).toBe('opened');
    expect(execFile.mock.calls[0].slice(0, 2)).toEqual(['open', [path.join(dir, 'folder')]]);
  });

  it('applies the same path checks as open', async () => {
    expect((await editor({ path: path.join(dir, 'nope.ts') })).status).toBe(404);
    expect((await editor({ path: path.join(dir, 'report.pdf'), line: -1 })).status).toBe(400);
    expect(execFile).not.toHaveBeenCalled();
    expect((await (await editor({ path: '/etc/hosts' })).json()).action).toBe('revealed');
    expect(execFile.mock.calls[0].slice(0, 2)).toEqual([
      'open',
      ['-R', fs.realpathSync('/etc/hosts')],
    ]);
  });
});

describe('projectFolder', () => {
  it('is the git root above the session directory, else the directory itself', () => {
    const roots = [dir];
    expect(projectFolder(path.join(dir, 'proj', 'src'), roots)).toBe(path.join(dir, 'proj'));
    expect(projectFolder(path.join(dir, 'folder'), roots)).toBe(path.join(dir, 'folder'));
  });

  it('is null for a root itself, outside the roots or without a usable directory', () => {
    const roots = [dir];
    expect(projectFolder(dir, roots)).toBeNull();
    expect(projectFolder('/etc', roots)).toBeNull();
    expect(projectFolder(path.join(dir, 'report.pdf'), roots)).toBeNull();
    expect(projectFolder('rel/dir', roots)).toBeNull();
    expect(projectFolder(undefined, roots)).toBeNull();
  });
});

describe('remote access (AC-5)', () => {
  it('blocks a non-loopback request without pairing token', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fileopen-remote-'));
    process.env.DEVORBIT_DATA_PATH = dataDir;
    process.env.DEVORBIT_REMOTE = 'true';
    remoteAccess.resetTokenCache();
    try {
      const res = await post(
        { path: path.join(dir, 'report.pdf') },
        { 'X-Forwarded-For': '100.64.0.7' }
      );
      expect(res.status).toBe(401);
      expect(execFile).not.toHaveBeenCalled();
    } finally {
      delete process.env.DEVORBIT_REMOTE;
      delete process.env.DEVORBIT_DATA_PATH;
      remoteAccess.resetTokenCache();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('refuses the opaque "null" origin (sandboxed iframes send it too)', () => {
    expect(remoteAccess.isLoopbackOrigin('null')).toBe(false);
  });
});

describe('resolveOpenTarget', () => {
  it('expands ~ against the home directory', () => {
    expect(() => resolveOpenTarget('~/definitely-missing-188.pdf', undefined)).toThrow(/not found/);
  });
});
