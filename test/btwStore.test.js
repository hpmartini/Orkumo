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
const OLD = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const NEW = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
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

  it('lists nothing for a session without /btw', async () => {
    expect(await store.list(SESSION)).toEqual([]);
  });

  it('saves an entry and updates it by id (a page scrolled further), newest first', async () => {
    await store.save(SESSION, entry());
    await store.save(SESSION, entry({ id: 'b2', question: 'Zweite Frage', at: 1_765_000_100_000 }));
    await store.save(SESSION, entry({ answer: 'Pinguin\n\n1\n2', more: true }));
    const list = await store.list(SESSION);
    expect(list.map((e) => e.id)).toEqual(['b2', 'b1']);
    expect(list[1]).toMatchObject({ answer: 'Pinguin\n\n1\n2', more: true });
  });

  it('keeps sessions apart and survives a new store on the same dir', async () => {
    await store.save(SESSION, entry());
    expect(await createBtwStore(dir).list(SESSION)).toHaveLength(1);
    expect(await store.list('other-session')).toEqual([]);
  });

  it('rejects session ids that could leave the store dir', async () => {
    await expect(store.save('../escape', entry())).rejects.toThrow(/session/i);
    await expect(store.list('a/b')).rejects.toThrow(/session/i);
    expect(fs.readdirSync(path.dirname(dir)).some((f) => f === 'escape.json')).toBe(false);
  });

  it('rejects malformed entries and caps the answer size', async () => {
    await expect(store.save(SESSION, entry({ question: '' }))).rejects.toThrow();
    await expect(store.save(SESSION, entry({ answer: 'x'.repeat(200_001) }))).rejects.toThrow();
    expect(await store.list(SESSION)).toEqual([]);
  });

  it('keeps the newest 200 entries of a session', async () => {
    for (let i = 0; i < 205; i++)
      await store.save(
        SESSION,
        entry({ id: `b${i}`, question: `Frage ${i}`, answer: `A${i}`, at: i })
      );
    const list = await store.list(SESSION);
    expect(list).toHaveLength(200);
    expect(list[0].id).toBe('b204');
    expect(list.some((e) => e.id === 'b0')).toBe(false);
  });

  describe('chain across /clear', () => {
    it('lists the entries of the predecessors, newest first, and saves links.json as { new: old }', async () => {
      await store.save(OLD, entry({ id: 'o1', at: 10 }));
      store.link(OLD, NEW);
      await store.save(NEW, entry({ id: 'n1', question: 'Neu', answer: 'x', at: 20 }));
      expect((await store.list(NEW)).map((e) => e.id)).toEqual(['n1', 'o1']);
      expect((await store.list(OLD)).map((e) => e.id)).toEqual(['o1']);
      expect(JSON.parse(fs.readFileSync(path.join(dir, 'links.json'), 'utf8'))).toEqual({
        [NEW]: OLD,
      });
      expect((await createBtwStore(dir).list(NEW)).length).toBe(2);
    });

    it('keeps an existing link, refuses self and ring links and bad ids', async () => {
      store.link(OLD, NEW);
      store.link('third-session', NEW);
      store.link(NEW, OLD);
      store.link(NEW, NEW);
      store.link('../x', 'y');
      expect(JSON.parse(fs.readFileSync(path.join(dir, 'links.json'), 'utf8'))).toEqual({
        [NEW]: OLD,
      });
      // a hand-made ring does not hang list()
      fs.writeFileSync(path.join(dir, 'links.json'), JSON.stringify({ [OLD]: NEW, [NEW]: OLD }));
      expect(await createBtwStore(dir).list(NEW)).toEqual([]);
    });

    it('never reads links.json as a session', async () => {
      store.link(OLD, NEW);
      await expect(store.list('links')).rejects.toThrow(/session/i);
      await expect(store.save('links', entry())).rejects.toMatchObject({ status: 400 });
    });
  });

  describe('one entry per question', () => {
    it('updates by id and keeps the longer answer, never a shorter one', async () => {
      await store.save(SESSION, entry({ answer: 'Pinguin\n\nund mehr', more: true }));
      await store.save(SESSION, entry({ answer: 'Pinguin', more: false, at: 5 }));
      const [e] = await store.list(SESSION);
      expect(e).toMatchObject({ id: 'b1', answer: 'Pinguin\n\nund mehr', more: true });
      expect(e.at).toBe(1_765_000_000_000);
    });

    it('matches by question (whitespace, trailing … as prefix) when one answer contains the other', async () => {
      await store.save(
        SESSION,
        entry({ id: 'b1', question: 'Was   ist\nein Pinguin?', answer: 'Vogel' })
      );
      await store.save(
        SESSION,
        entry({ id: 'zz', question: 'Was ist ein Pin…', answer: 'Vogel,  flugunfähig', at: 9 })
      );
      const list = await store.list(SESSION);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ id: 'b1', answer: 'Vogel,  flugunfähig' });
      // same question, unrelated answer: a new entry
      await store.save(
        SESSION,
        entry({ id: 'b3', question: 'Was ist ein Pinguin?', answer: 'Etwas ganz anderes', at: 11 })
      );
      expect(await store.list(SESSION)).toHaveLength(2);
    });

    it('does not double an entry of a predecessor in the new session', async () => {
      await store.save(OLD, entry({ answer: 'Pinguin' }));
      store.link(OLD, NEW);
      await store.save(NEW, entry({ id: 'other-id', answer: 'Pinguin und mehr' }));
      expect(fs.existsSync(path.join(dir, `${NEW}.json`))).toBe(false);
      const list = await store.list(NEW);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ id: 'b1', answer: 'Pinguin und mehr' });
    });
  });

  describe('questions from history.jsonl', () => {
    let history;
    const line = (over) =>
      JSON.stringify({ project: '/w/a', sessionId: OLD, timestamp: 1000, ...over });
    const write = (...lines) => fs.writeFileSync(history, lines.join('\n') + '\n');
    beforeEach(() => {
      history = path.join(dir, 'history-fixture', 'history.jsonl');
      fs.mkdirSync(path.dirname(history));
      store = createBtwStore(dir, { historyFile: history });
    });

    it('adds unanswered questions of the chain as missing, ignores empty /btw and other sessions', async () => {
      write(
        line({ display: '/btw Wie hoch ist der Turm?', timestamp: 1000 }),
        line({ display: '/btw   ', timestamp: 1100 }),
        line({ display: 'kein btw', timestamp: 1200 }),
        line({ display: '/btw fremd', sessionId: 'someone-else', timestamp: 1300 }),
        line({ display: '/btw Neue Frage', sessionId: NEW, timestamp: 1400 })
      );
      store.link(OLD, NEW);
      const list = await store.list(NEW);
      expect(list).toEqual([
        {
          id: 'history-1400',
          question: 'Neue Frage',
          answer: '',
          more: false,
          at: 1400,
          missing: true,
        },
        {
          id: 'history-1000',
          question: 'Wie hoch ist der Turm?',
          answer: '',
          more: false,
          at: 1000,
          missing: true,
        },
      ]);
      // never persisted
      expect(fs.existsSync(path.join(dir, `${NEW}.json`))).toBe(false);
      expect(fs.existsSync(path.join(dir, `${OLD}.json`))).toBe(false);
    });

    it('gives a stored entry the full question and the time of the history', async () => {
      write(line({ display: '/btw Wie hoch ist der Turm wirklich genau?', timestamp: 1000 }));
      await store.save(
        OLD,
        entry({ question: 'Wie hoch ist der Turm wirk…', answer: 'Hoch', at: 5000 })
      );
      const list = await store.list(OLD);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        question: 'Wie hoch ist der Turm wirklich genau?',
        answer: 'Hoch',
        at: 1000,
      });
      expect(list[0]).not.toHaveProperty('missing');
      expect(
        JSON.parse(fs.readFileSync(path.join(dir, `${OLD}.json`), 'utf8'))[0].question
      ).toMatch(/…$/);
    });

    it('keeps the answer of a question asked again apart, a re-read of it is no new entry', async () => {
      const ask = (timestamp) => line({ display: '/btw Läuft der Test?', timestamp });
      const read = (id, answer, at) => entry({ id, question: 'Läuft der Test?', answer, at });
      write(ask(1000));
      await store.save(OLD, read('a', 'Ja', 2000));
      write(ask(1000), ask(3000));
      await store.save(OLD, read('b', 'Ja, seit 10 Minuten', 4000));
      // after a page reload the screen is read under a new id
      await store.save(OLD, read('c', 'Ja, seit 10 Minuten, fertig', 5000));
      await store.save(OLD, read('d', 'Ja', 6000));
      const list = await store.list(OLD);
      expect(list.map((e) => [e.id, e.answer, e.at])).toEqual([
        ['b', 'Ja, seit 10 Minuten, fertig', 3000],
        ['a', 'Ja', 1000],
      ]);
    });

    it('re-reads the file when it changed and works without it', async () => {
      expect(await store.list(OLD)).toEqual([]);
      write(line({ display: '/btw Eins', timestamp: 1 }));
      expect(await store.list(OLD)).toHaveLength(1);
      write(
        line({ display: '/btw Eins', timestamp: 1 }),
        line({ display: '/btw Zwei', timestamp: 2 })
      );
      expect(await store.list(OLD)).toHaveLength(2);
    });
  });
});
