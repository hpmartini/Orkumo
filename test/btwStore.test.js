/**
 * The store of a session's /btw answers (server/services/btwStore.js). Claude Code keeps them
 * nowhere (not in the transcript, history.jsonl only has the question): the UI reads them from
 * the pane's screen and saves them here, one entry per question, updated while the user scrolls.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { createBtwStore } from '../server/services/btwStore.js';

const SESSION = '3f1c2b9e-7a4d-4c1e-9b2a-1d2e3f4a5b6c';
const entry = (over = {}) => ({
  id: 'b1',
  question: 'Welches Wort solltest du dir merken?',
  answer: 'Pinguin',
  more: false,
  at: 1_765_000_000_000,
  ...over,
});

describe('btwStore', () => {
  let dir;
  let store;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'btw-store-'));
    store = createBtwStore(dir);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('lists nothing for a session without /btw', () => {
    expect(store.list(SESSION)).toEqual([]);
  });

  it('saves an entry and updates it by id (a page scrolled further), newest first', () => {
    store.save(SESSION, entry());
    store.save(SESSION, entry({ id: 'b2', question: 'Zweite Frage', at: 1_765_000_100_000 }));
    store.save(SESSION, entry({ answer: 'Pinguin\n\n1\n2', more: true }));
    const list = store.list(SESSION);
    expect(list.map((e) => e.id)).toEqual(['b2', 'b1']);
    expect(list[1]).toMatchObject({ answer: 'Pinguin\n\n1\n2', more: true });
  });

  it('keeps sessions apart and survives a new store on the same dir', () => {
    store.save(SESSION, entry());
    expect(createBtwStore(dir).list(SESSION)).toHaveLength(1);
    expect(store.list('other-session')).toEqual([]);
  });

  it('rejects session ids that could leave the store dir', () => {
    expect(() => store.save('../escape', entry())).toThrow(/session/i);
    expect(() => store.list('a/b')).toThrow(/session/i);
    expect(fs.readdirSync(path.dirname(dir)).some((f) => f === 'escape.json')).toBe(false);
  });

  it('rejects malformed entries and caps the answer size', () => {
    expect(() => store.save(SESSION, entry({ question: '' }))).toThrow();
    expect(() => store.save(SESSION, entry({ answer: 'x'.repeat(200_001) }))).toThrow();
    expect(store.list(SESSION)).toEqual([]);
  });

  it('keeps the newest 200 entries of a session', () => {
    for (let i = 0; i < 205; i++) store.save(SESSION, entry({ id: `b${i}`, at: i }));
    const list = store.list(SESSION);
    expect(list).toHaveLength(200);
    expect(list[0].id).toBe('b204');
    expect(list.some((e) => e.id === 'b0')).toBe(false);
  });
});
