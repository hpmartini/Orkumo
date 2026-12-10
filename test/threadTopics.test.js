import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { createThreadStore, routedEntries } from '../server/services/orchestratorThreads.js';
import {
  AUTO_ASSIGN_CONFIDENCE,
  SUGGEST_CONFIDENCE,
  applySuggestion,
  applyVerdict,
  createTopicAssigner,
  assignEntry,
  dismissSuggestion,
  effectiveOverrides,
  slugify,
  syncPostfachTopics,
  sameTopic,
  syncTopics,
  topicFields,
  topicKey,
  topicsView,
  undoOp,
} from '../server/services/threadTopics.js';

const T0 = 1_800_000_000_000;
const storeOf = () => createThreadStore(fs.mkdtempSync(path.join(os.tmpdir(), 'topics-')));

/** A store with one orchestrator ("lead") and a thread per name, topics started at T0 */
function setup(names = ['Billing']) {
  const store = storeOf();
  const threads = names.map((n) =>
    store.create('lead', { name: { project: n, task: n }, now: T0 - 1000 })
  );
  store.topics('lead', (doc) => syncTopics(doc, [], { now: T0 }));
  return { store, threads };
}

const user = (key, text, ts) => ({ kind: 'user', key, text, ts });
const answer = (key, text, ts) => ({ kind: 'answer', key, text, first: text, ts });

/** Routed entries as the server builds them (effective overrides of both layers) */
const routed = (store, items) => {
  const { threads, overrides } = store.state('lead');
  return routedEntries(items, threads, overrides);
};

/** One pass + the verdicts the fake model gives per key; what the UI would see afterwards */
function run(store, items, verdicts) {
  const jobs = store.topics('lead', (doc) =>
    syncTopics(doc, routed(store, items), { now: T0 + 10 })
  );
  for (const job of jobs)
    store.topics('lead', (doc, add) =>
      applyVerdict(doc, job, verdicts[job.key] ?? null, add, T0 + 20)
    );
  // the next poll lets answers follow their prompts
  store.topics('lead', (doc) => syncTopics(doc, routed(store, items), { now: T0 + 30 }));
  return { jobs, entries: routed(store, items), topics: store.state('lead').topics };
}

describe('slugify (one topic = one id)', () => {
  it('makes handoff-style ids', () => {
    expect(slugify('Orkumo Threads – Themen')).toBe('orkumo-threads-themen');
    expect(slugify('Größe ändern')).toBe('groesse-aendern');
    expect(slugify('  ')).toBe('');
  });
});

describe('AC-1 every new message gets a topic', () => {
  it('history before topics began is never judged', () => {
    const store = storeOf();
    const jobs = store.topics('lead', (doc) =>
      syncTopics(doc, [{ kind: 'user', key: 'old', text: 'x', ts: T0 - 5, thread: null }], {
        now: T0,
      })
    );
    expect(jobs).toEqual([]);
    expect(store.state('lead').topics.since).toBe(T0);
  });

  it('a new topic opens a thread, a known topic lands in its thread, answers follow', () => {
    const { store, threads } = setup(['Billing']);
    const items = [
      user('u1', 'Invoice PDF has the wrong VAT line', T0 + 1),
      answer('a1', 'I will fix the VAT line.', T0 + 2),
      user('u2', 'Plan the team offsite in March', T0 + 3),
      answer('a2', 'Offsite options: …', T0 + 4),
      user('u3', 'Docs: the onboarding guide misses the setup step', T0 + 5),
    ];
    const { jobs, entries, topics } = run(store, items, {
      u1: { thread: threads[0].id, newTopic: null, confidence: 0.95 },
      u2: {
        thread: null,
        newTopic: { slug: 'team-offsite', name: 'Team offsite' },
        confidence: 0.9,
      },
      u3: {
        thread: null,
        newTopic: { slug: 'onboarding-guide', name: 'Onboarding guide' },
        confidence: 0.92,
      },
    });
    expect(jobs.map((j) => j.key)).toEqual(['u1', 'u2', 'u3']);
    const all = store.state('lead').threads;
    const offsite = all.find((t) => t.slug === 'team-offsite');
    const guide = all.find((t) => t.slug === 'onboarding-guide');
    expect(offsite && guide).toBeTruthy();
    const where = Object.fromEntries(entries.map((e) => [e.key, e.thread]));
    expect(where).toEqual({
      u1: threads[0].id,
      a1: threads[0].id,
      u2: offsite.id,
      a2: offsite.id,
      u3: guide.id,
    });
    expect(topicsView(topics).entries.u2).toMatchObject({ status: 'auto', thread: offsite.id });
  });

  it('agent and user messages inside a thread are judged but never moved by themselves', () => {
    const { store, threads } = setup(['Billing']);
    const tag = threads[0].tag;
    const items = [user('u1', `${tag}\nAnd the newsletter template?`, T0 + 1)];
    const { entries, topics } = run(store, items, {
      u1: { thread: null, newTopic: { slug: 'newsletter', name: 'Newsletter' }, confidence: 0.99 },
    });
    expect(entries[0].thread).toBe(threads[0].id);
    expect(topics.suggestions).toHaveLength(1);
  });
});

describe('AC-5 automatic only above the named threshold', () => {
  const cases = [
    [AUTO_ASSIGN_CONFIDENCE, 'auto'],
    [AUTO_ASSIGN_CONFIDENCE - 0.01, 'suggested'],
    [SUGGEST_CONFIDENCE, 'suggested'],
    [SUGGEST_CONFIDENCE - 0.01, 'kept'],
  ];
  for (const [confidence, status] of cases)
    it(`confidence ${confidence} → ${status}`, () => {
      const { store, threads } = setup(['Billing']);
      const items = [user('u1', 'VAT question', T0 + 1)];
      const { entries, topics } = run(store, items, {
        u1: { thread: threads[0].id, newTopic: null, confidence },
      });
      expect(topics.entries.u1.status).toBe(status);
      expect(entries[0].thread).toBe(status === 'auto' ? threads[0].id : null);
    });

  it('thresholds are the documented ones', () => {
    expect(AUTO_ASSIGN_CONFIDENCE).toBe(0.85);
    expect(SUGGEST_CONFIDENCE).toBe(0.5);
  });
});

describe('AC-7 a failed model leaves the message where it is, marked not assigned', () => {
  it('null verdict → unassigned, stays in the main chat', () => {
    const { store } = setup(['Billing']);
    const { entries, topics } = run(store, [user('u1', 'x', T0 + 1)], {});
    expect(entries[0].thread).toBe(null);
    expect(topicsView(topics).entries.u1.status).toBe('unassigned');
  });
});

describe('AC-2 a correction with one click, kept on reload', () => {
  it('moves the message and its answer, beats a later verdict, undo restores', () => {
    const { store, threads } = setup(['Billing', 'Docs']);
    const items = [user('u1', 'VAT question', T0 + 1), answer('a1', 'Sure', T0 + 2)];
    run(store, items, { u1: { thread: threads[0].id, newTopic: null, confidence: 0.9 } });
    const op = store.topics('lead', (doc, add) =>
      assignEntry(doc, routed(store, items), 'u1', threads[1].id, add, T0 + 40)
    );
    const again = routed(store, items);
    expect(again.map((e) => e.thread)).toEqual([threads[1].id, threads[1].id]);
    // the user's word beats a later model verdict
    store.topics('lead', (doc, add) =>
      applyVerdict(doc, { key: 'u1', thread: null }, { thread: threads[0].id, confidence: 1 }, add)
    );
    expect(routed(store, items)[0].thread).toBe(threads[1].id);
    store.topics('lead', (doc) => undoOp(doc, op.id));
    expect(routed(store, items).map((e) => e.thread)).toEqual([threads[0].id, threads[0].id]);
  });

  it('to a new topic: a thread with that slug; to main: back to the main chat', () => {
    const { store } = setup(['Billing']);
    const items = [user('u1', 'Offsite?', T0 + 1)];
    run(store, items, {});
    store.topics('lead', (doc, add) =>
      assignEntry(doc, routed(store, items), 'u1', { name: 'Team Offsite' }, add, T0 + 40)
    );
    const made = store.state('lead').threads.find((t) => t.slug === 'team-offsite');
    expect(routed(store, items)[0].thread).toBe(made.id);
    store.topics('lead', (doc, add) => assignEntry(doc, routed(store, items), 'u1', 'main', add));
    expect(routed(store, items)[0].thread).toBe(null);
  });
});

describe('AC-3 split a second topic off, undo with one click, nothing lost', () => {
  it('suggests, splits, undoes; message counts stay', () => {
    const { store, threads } = setup(['Billing']);
    const tag = threads[0].tag;
    const items = [
      user('u1', `${tag}\nInvoice layout`, T0 + 1),
      answer('a1', `${tag}\nDone`, T0 + 2),
      user('u2', `${tag}\nAlso: the newsletter template is broken`, T0 + 3),
      answer('a2', `${tag}\nLooking at the newsletter`, T0 + 4),
    ];
    const { topics } = run(store, items, {
      u1: { thread: threads[0].id, confidence: 0.95 },
      u2: { thread: null, newTopic: { slug: 'newsletter', name: 'Newsletter' }, confidence: 0.9 },
    });
    const [s] = topics.suggestions;
    expect(s).toMatchObject({ kind: 'split', thread: threads[0].id, keys: ['u2'] });
    const before = routed(store, items).length;
    const op = store.topics('lead', (doc, add) =>
      applySuggestion(doc, routed(store, items), s.id, add)
    );
    const after = routed(store, items);
    const news = store.state('lead').threads.find((t) => t.slug === 'newsletter');
    expect(after.length).toBe(before);
    expect(after.filter((e) => e.thread === news.id).map((e) => e.key)).toEqual(['u2', 'a2']);
    expect(after.filter((e) => e.thread === threads[0].id).map((e) => e.key)).toEqual(['u1', 'a1']);
    store.topics('lead', (doc) => undoOp(doc, op.id));
    const undone = routed(store, items);
    expect(undone.length).toBe(before);
    expect(undone.every((e) => e.thread === threads[0].id)).toBe(true);
    // the made thread is closed, not deleted; the undone suggestion is offered again
    expect(store.state('lead').threads.find((t) => t.id === news.id).closed).toBe(true);
    expect(store.state('lead').topics.suggestions).toMatchObject([{ kind: 'split', keys: ['u2'] }]);
  });

  it('messages the model moved into the thread count as its topic: one stray one is a split, not a merge', () => {
    const { store, threads } = setup(['Offsite']);
    const off = threads[0];
    // two main-chat messages the model sends to a new "newsletter" thread, then one about the
    // offsite written inside that thread
    const first = [
      user('m1', 'newsletter draft', T0 + 1),
      user('m2', 'newsletter section', T0 + 2),
    ];
    run(store, first, {
      m1: { thread: null, newTopic: { slug: 'newsletter', name: 'Newsletter' }, confidence: 0.93 },
      m2: { thread: null, newTopic: { slug: 'newsletter', name: 'Newsletter' }, confidence: 0.93 },
    });
    const news = store.state('lead').threads.find((t) => t.slug === 'newsletter');
    const items = [...first, user('m3', `${news.tag}\nbook the offsite venue`, T0 + 3)];
    const { topics } = run(store, items, { m3: { thread: off.id, confidence: 0.9 } });
    expect(topics.suggestions).toHaveLength(1);
    expect(topics.suggestions[0]).toMatchObject({ kind: 'split', thread: news.id, keys: ['m3'] });
  });

  it('undo of a split gives each message its state back; answers stay answers', () => {
    const { store, threads } = setup(['Billing']);
    const tag = threads[0].tag;
    const items = [
      user('u1', `${tag}\nInvoice layout`, T0 + 1),
      user('u2', `${tag}\nnewsletter template`, T0 + 3),
      answer('a2', `${tag}\nok`, T0 + 4),
    ];
    const { topics } = run(store, items, {
      u1: { thread: threads[0].id, confidence: 0.95 },
      u2: { thread: null, newTopic: { slug: 'newsletter', name: 'Newsletter' }, confidence: 0.9 },
    });
    const was = structuredClone(store.state('lead').topics.entries);
    const op = store.topics('lead', (doc, add) =>
      applySuggestion(doc, routed(store, items), topics.suggestions[0].id, add)
    );
    expect(store.state('lead').topics.entries.a2.by).toBe('turn');
    expect(Object.keys(topicsView(store.state('lead').topics).entries)).toEqual(['u1', 'u2']);
    store.topics('lead', (doc) => undoOp(doc, op.id));
    const now = store.state('lead').topics.entries;
    for (const k of ['u1', 'u2', 'a2']) expect({ ...now[k], at: 0 }).toEqual({ ...was[k], at: 0 });
  });

  it('dismiss keeps it away', () => {
    const { store, threads } = setup(['Billing']);
    const items = [user('u2', `${threads[0].tag}\nnewsletter`, T0 + 3)];
    const { topics } = run(store, items, {
      u2: { thread: null, newTopic: { slug: 'newsletter', name: 'Newsletter' }, confidence: 0.9 },
    });
    store.topics('lead', (doc) => dismissSuggestion(doc, topics.suggestions[0].id));
    run(store, items, {});
    expect(store.state('lead').topics.suggestions).toEqual([]);
  });
});

describe('AC-4 merge two threads on one topic, undo with one click, nothing lost', () => {
  it('half a thread on another thread is a split, not a merge (most = more than half)', () => {
    const { store, threads } = setup(['Search', 'Search 2']);
    const [a, b] = threads;
    const items = [
      user('u1', `${b.tag}\nIndex size`, T0 + 1),
      user('u2', `${b.tag}\nSynonym list for shoes`, T0 + 2),
    ];
    const { topics } = run(store, items, {
      u1: { thread: b.id, confidence: 0.95 },
      u2: { thread: a.id, confidence: 0.9 },
    });
    expect(topics.suggestions.map((s) => s.kind)).toEqual(['split']);
  });

  it('most of a thread on another thread → merge suggestion', () => {
    const { store, threads } = setup(['Search', 'Search 2']);
    const [a, b] = threads;
    const items = [
      user('u1', `${a.tag}\nSynonyms`, T0 + 1),
      user('u2', `${b.tag}\nSynonym list for shoes`, T0 + 2),
      answer('a2', `${b.tag}\nok`, T0 + 3),
    ];
    const { topics } = run(store, items, {
      u1: { thread: a.id, confidence: 0.95 },
      u2: { thread: a.id, confidence: 0.9 },
    });
    const [s] = topics.suggestions;
    expect(s).toMatchObject({ kind: 'merge', thread: b.id, into: a.id });
    const before = routed(store, items).length;
    const op = store.topics('lead', (doc, add) =>
      applySuggestion(doc, routed(store, items), s.id, add)
    );
    const after = routed(store, items);
    expect(after.length).toBe(before);
    expect(after.every((e) => e.thread === a.id)).toBe(true);
    // the tidy-up layer is untouched: the merge lives in the topic layer
    expect(
      effectiveOverrides({ entries: {}, merged: {} }, store.state('lead').topics).merged
    ).toEqual({
      [b.id]: a.id,
    });
    store.topics('lead', (doc) => undoOp(doc, op.id));
    expect(routed(store, items).map((e) => e.thread)).toEqual([a.id, b.id, b.id]);
  });
});

describe('AC-6 Postfach topic = thread id', () => {
  it('a --thema row opens the thread with exactly that slug once', () => {
    const { store } = setup([]);
    const rows = [
      {
        id: 1,
        ts: new Date(T0 + 5).toISOString(),
        von: 'w1',
        an: 'lead',
        typ: 'AUFTRAG',
        thema: 'Shop Relaunch',
        text: 'Build it',
      },
      {
        id: 2,
        ts: new Date(T0 + 6).toISOString(),
        von: 'w1',
        an: 'lead',
        typ: 'STATUS',
        thema: 'Shop Relaunch',
        text: 'half',
      },
      {
        id: 3,
        ts: new Date(T0 - 6).toISOString(),
        von: 'w1',
        an: 'lead',
        typ: 'AUFTRAG',
        thema: 'old',
        text: 'x',
      },
    ];
    store.topics('lead', (doc, add) => syncPostfachTopics(doc, rows, add));
    store.topics('lead', (doc, add) => syncPostfachTopics(doc, rows, add));
    const made = store.state('lead').threads.filter((t) => t.slug);
    expect(made.map((t) => t.slug)).toEqual(['Shop Relaunch']);
    expect(made[0].origin).toMatchObject({ text: 'Build it', from: 'agent' });
  });
});

describe('review round 1: undo stays exact, nothing is lost', () => {
  it('an answer that arrives after the click goes back with its prompt on undo', () => {
    const { store } = setup(['Billing']);
    const before = [user('u1', 'Offsite?', T0 + 1)];
    run(store, before, {});
    const op = store.topics('lead', (doc, add) =>
      assignEntry(doc, routed(store, before), 'u1', { name: 'Team Offsite' }, add, T0 + 40)
    );
    const made = store.state('lead').threads.find((t) => t.slug === 'team-offsite');
    // the agent answers after the click; the next poll lets the answer follow its prompt
    const items = [...before, answer('a1', 'Sure', T0 + 50)];
    store.topics('lead', (doc) => syncTopics(doc, routed(store, items), { now: T0 + 60 }));
    expect(routed(store, items).map((e) => e.thread)).toEqual([made.id, made.id]);
    store.topics('lead', (doc) => undoOp(doc, op.id));
    store.topics('lead', (doc) => syncTopics(doc, routed(store, items), { now: T0 + 70 }));
    expect(routed(store, items).map((e) => e.thread)).toEqual([null, null]);
    expect(store.state('lead').threads.find((t) => t.id === made.id).closed).toBe(true);
  });

  it('only the last step is undone; older ones follow one click each (a stack)', () => {
    const { store, threads } = setup(['Billing', 'Docs']);
    const items = [user('u1', 'VAT question', T0 + 1)];
    run(store, items, {});
    const first = store.topics('lead', (doc, add) =>
      assignEntry(doc, routed(store, items), 'u1', threads[0].id, add, T0 + 40)
    );
    const second = store.topics('lead', (doc, add) =>
      assignEntry(doc, routed(store, items), 'u1', threads[1].id, add, T0 + 50)
    );
    expect(() => store.topics('lead', (doc) => undoOp(doc, first.id))).toThrow(/later step/);
    expect(topicsView(store.state('lead').topics).lastOp.id).toBe(second.id);
    store.topics('lead', (doc) => undoOp(doc, second.id));
    expect(topicsView(store.state('lead').topics).lastOp.id).toBe(first.id);
    store.topics('lead', (doc) => undoOp(doc, first.id));
    expect(routed(store, items)[0].thread).toBe(null);
  });

  it('after a merge no message still suggests the thread it now is in', () => {
    const { store, threads } = setup(['Search', 'Search 2']);
    const [a, b] = threads;
    const items = [
      user('u1', `${a.tag}\nSynonyms`, T0 + 1),
      user('u2', `${b.tag}\nSynonym list for shoes`, T0 + 2),
    ];
    const { topics } = run(store, items, {
      u1: { thread: a.id, confidence: 0.95 },
      u2: { thread: a.id, confidence: 0.9 },
    });
    const op = store.topics('lead', (doc, add) =>
      applySuggestion(doc, routed(store, items), topics.suggestions[0].id, add)
    );
    const view = topicsView(store.state('lead').topics);
    expect(view.entries.u2.status).toBe('kept');
    expect(view.entries.u2.suggest).toBeUndefined();
    store.topics('lead', (doc) => undoOp(doc, op.id));
    expect(topicsView(store.state('lead').topics).entries.u2.status).toBe('suggested');
  });

  it('a new session id (/clear) carries the topic layer to the new owner', () => {
    const { store } = setup(['Billing']);
    const items = [user('u1', 'Offsite?', T0 + 1)];
    run(store, items, {});
    store.topics('lead', (doc, add) =>
      assignEntry(doc, routed(store, items), 'u1', { name: 'Team Offsite' }, add, T0 + 40)
    );
    const had = store.state('lead').topics;
    expect(store.moveOwner('lead', 'lead-2')).toBe(true);
    const moved = store.state('lead-2').topics;
    expect(moved.routes).toEqual(had.routes);
    expect(moved.entries).toEqual(had.entries);
    expect(moved.ops.map((o) => o.id)).toEqual(had.ops.map((o) => o.id));
    expect(moved.since).toBe(had.since);
  });
});

describe('the background assigner', () => {
  it('a verdict that cannot be stored is not asked again (no endless model calls)', async () => {
    const { store } = setup(['Billing']);
    const items = [user('u1', 'Offsite?', T0 + 1)];
    let calls = 0;
    const broken = {
      ...store,
      topics: (owner, fn) => {
        if (fn.length === 2 && calls > 0) throw new Error('disk full');
        return store.topics(owner, fn);
      },
      state: store.state,
    };
    const assigner = createTopicAssigner({
      store: broken,
      classify: async () => {
        calls++;
        return { thread: null, newTopic: null, confidence: 0 };
      },
      log: { warn: () => {} },
    });
    for (let i = 0; i < 3; i++) {
      assigner.sync('lead', routed(store, items));
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(calls).toBe(1);
  });
});

describe('follow-up: one topic id across Postfach, threads and handoff', () => {
  const row = (id, thema, ms, text = 'x') => ({
    id,
    ts: new Date(T0 + ms).toISOString(),
    von: 'w1',
    an: 'lead',
    typ: 'AUFTRAG',
    thema,
    text,
  });

  it('topicKey: case, umlauts, spaces and separators give one key; an all-symbol topic keeps itself', () => {
    expect(topicKey('Größe Tabelle')).toBe(topicKey('groesse-tabelle'));
    expect(topicKey('  Release   Notes ')).toBe(topicKey('release_notes'));
    expect(topicKey('Café')).toBe(topicKey('cafe'));
    expect(sameTopic('🚀', '🚀')).toBe(true);
    expect(sameTopic('🚀', '🛸')).toBe(false);
    expect(sameTopic('', '')).toBe(false);
  });

  it('a --thema row lands in the thread the model opened under another spelling (no second thread)', () => {
    const { store } = setup([]);
    const items = [user('u1', 'release notes draft', T0 + 1)];
    run(store, items, {
      u1: {
        thread: null,
        newTopic: { slug: 'release-notes', name: 'Release notes' },
        confidence: 0.95,
      },
    });
    const made = store.state('lead').threads.filter((t) => t.slug);
    expect(made.map((t) => t.slug)).toEqual(['release-notes']);
    const rows = [row(1, 'Release Notes', 50, 'please ship'), row(2, 'RELEASE_notes', 60)];
    store.topics('lead', (doc, add) => syncPostfachTopics(doc, rows, add));
    const after = store.state('lead').threads.filter((t) => t.slug);
    expect(after.map((t) => t.slug)).toEqual(['release-notes']);
    // the thread shows both rows as its mail
    expect(topicFields(after[0], rows, null).mail.map((m) => m.id)).toEqual([1, 2]);
  });

  it('the model and a correction reach the Postfach thread under another spelling', () => {
    const { store } = setup([]);
    store.topics('lead', (doc, add) => syncPostfachTopics(doc, [row(1, 'Größe Tabelle', 5)], add));
    const items = [user('u1', 'size chart', T0 + 10), user('u2', 'size chart 2', T0 + 11)];
    run(store, items, {
      u1: {
        thread: null,
        newTopic: { slug: 'groesse-tabelle', name: 'Grösse Tabelle' },
        confidence: 0.95,
      },
    });
    store.topics('lead', (doc, add) =>
      assignEntry(doc, routed(store, items), 'u2', { name: 'größe  TABELLE' }, add, T0 + 40)
    );
    const topical = store.state('lead').threads.filter((t) => t.slug);
    expect(topical.map((t) => t.slug)).toEqual(['Größe Tabelle']);
    expect(routed(store, items).map((e) => e.thread)).toEqual([topical[0].id, topical[0].id]);
  });

  it('the handoff file is found under the other spelling, never outside the handoff dir', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-'));
    fs.writeFileSync(path.join(dir, 'release-notes.md'), '# x');
    expect(topicFields({ slug: 'Release Notes' }, [], dir).handoff).toBe(
      path.join(dir, 'release-notes.md')
    );
    // a topic spelled like a path still only finds files listed in the handoff dir
    const traversal = topicFields({ slug: '../release-notes' }, [], dir).handoff;
    expect(traversal === null || path.dirname(traversal) === dir).toBe(true);
    expect(topicFields({ slug: '../../etc/passwd' }, [], dir).handoff).toBe(null);
    expect(topicFields({ slug: 'other' }, [], dir).handoff).toBe(null);
  });
});

describe('follow-up: undo offers the suggestion again, the chip names the merge target', () => {
  it('after undo of a split the split is suggested again; an explicit dismiss still keeps it away', () => {
    const { store, threads } = setup(['Billing']);
    const items = [
      user('u1', `${threads[0].tag}\nInvoice`, T0 + 1),
      user('u2', `${threads[0].tag}\nnewsletter template`, T0 + 3),
    ];
    const { topics } = run(store, items, {
      u1: { thread: threads[0].id, confidence: 0.95 },
      u2: { thread: null, newTopic: { slug: 'newsletter', name: 'Newsletter' }, confidence: 0.9 },
    });
    const op = store.topics('lead', (doc, add) =>
      applySuggestion(doc, routed(store, items), topics.suggestions[0].id, add)
    );
    store.topics('lead', (doc) => undoOp(doc, op.id));
    const again = store.state('lead').topics.suggestions;
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ kind: 'split', thread: threads[0].id, keys: ['u2'] });
    store.topics('lead', (doc) => dismissSuggestion(doc, again[0].id));
    run(store, items, {});
    expect(store.state('lead').topics.suggestions).toEqual([]);
  });

  it('after undo of a merge the merge is suggested again', () => {
    const { store, threads } = setup(['Search', 'Search 2']);
    const [a, b] = threads;
    const items = [
      user('u1', `${a.tag}\nSynonyms`, T0 + 1),
      user('u2', `${b.tag}\nSynonym list for shoes`, T0 + 2),
    ];
    const { topics } = run(store, items, {
      u1: { thread: a.id, confidence: 0.95 },
      u2: { thread: a.id, confidence: 0.9 },
    });
    const op = store.topics('lead', (doc, add) =>
      applySuggestion(doc, routed(store, items), topics.suggestions[0].id, add)
    );
    store.topics('lead', (doc) => undoOp(doc, op.id));
    expect(store.state('lead').topics.suggestions).toMatchObject([
      { kind: 'merge', thread: b.id, into: a.id },
    ]);
  });

  it('after a merge the moved messages name the target thread; after undo their own again', () => {
    const { store, threads } = setup(['Search', 'Search 2']);
    const [a, b] = threads;
    const items = [
      user('u1', `${a.tag}\nSynonyms`, T0 + 1),
      user('u2', `${b.tag}\nSynonym list for shoes`, T0 + 2),
    ];
    const { topics } = run(store, items, {
      u1: { thread: a.id, confidence: 0.95 },
      u2: { thread: a.id, confidence: 0.9 },
    });
    const op = store.topics('lead', (doc, add) =>
      applySuggestion(doc, routed(store, items), topics.suggestions[0].id, add)
    );
    const view = () => {
      const s = store.state('lead');
      return topicsView(s.topics, s.overrides);
    };
    expect(view().entries.u2.thread).toBe(a.id);
    store.topics('lead', (doc) => undoOp(doc, op.id));
    expect(view().entries.u2.thread).toBe(b.id);
  });
});
