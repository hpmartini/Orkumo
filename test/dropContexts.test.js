import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { dropContexts } from '../server/services/settingsService.js';

const dirs = [];
const settingsFile = (content) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drop-contexts-'));
  dirs.push(dir);
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, JSON.stringify(content));
  return file;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('dropContexts', () => {
  it('a failed rewrite keeps the file, leaves no backup or temp file and does not throw', () => {
    const old = { favorites: ['a'], contexts: [{ id: 'all' }], activeContextId: 'all' };
    const file = settingsFile(old);
    const realRename = fs.renameSync;
    fs.renameSync = () => {
      throw new Error('EROFS');
    };
    try {
      expect(() => dropContexts(structuredClone(old), file)).not.toThrow();
    } finally {
      fs.renameSync = realRename;
    }
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(old);
    expect(fs.readdirSync(path.dirname(file))).toEqual(['settings.json']);
  });

  it('rewrites without the context keys and keeps one byte-identical backup', () => {
    const old = { favorites: ['a'], contexts: [], contextState: {} };
    const file = settingsFile(old);
    const before = fs.readFileSync(file);
    const settings = structuredClone(old);
    dropContexts(settings, file);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ favorites: ['a'] });
    const backups = fs.readdirSync(path.dirname(file)).filter((f) => f.includes('.bak-'));
    expect(backups).toHaveLength(1);
    expect(fs.readFileSync(path.join(path.dirname(file), backups[0]))).toEqual(before);
    expect(fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });
});
