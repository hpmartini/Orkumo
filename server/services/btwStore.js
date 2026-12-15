/**
 * A session's /btw answers. Claude Code shows them only as a TUI overlay (not in the transcript;
 * history.jsonl keeps the question alone), so the UI reads them from the pane's screen and saves
 * them here: one JSON file per session, one entry per question, updated by id as the user scrolls.
 * /clear gives the pane a new session id: `links.json` ({ new: old }) chains the sessions, so the
 * history stays whole. history.jsonl also has the questions whose answer was never captured; they
 * are listed (`missing`) but never stored.
 */
import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import { jsonLines, readTailAsync } from './globalSearch.js';

const MAX_ENTRIES = 200;
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;
// the chain file lives in the store dir and must not be readable as a session
const LINKS = 'links';

export const btwEntrySchema = z.object({
  id: z.string().min(1).max(64),
  question: z.string().min(1).max(4000),
  answer: z.string().max(200_000),
  /** More answer below what was seen (the overlay's ↓) */
  more: z.boolean(),
  at: z.number().int().nonnegative(),
});

const squash = (text) => text.replace(/\s+/g, ' ').trim();

/** Same question, whitespace aside; a question cut with `…` is a prefix of the full one */
function sameQuestion(a, b) {
  const [x, y] = [squash(a), squash(b)];
  const cut = (q) => q.endsWith('…') && q.length > 1;
  if (x === y) return true;
  return (cut(x) && y.startsWith(x.slice(0, -1))) || (cut(y) && x.startsWith(y.slice(0, -1)));
}

/** Same entry: same id or question, and one answer contains the other (a later or longer read) */
function sameEntry(a, b) {
  if (a.id !== b.id && !sameQuestion(a.question, b.question)) return false;
  const [x, y] = [squash(a.answer), squash(b.answer)];
  return x.includes(y) || y.includes(x);
}

const validId = (id) => typeof id === 'string' && SESSION_ID.test(id) && id !== LINKS;

export function createBtwStore(dir, { historyFile = null } = {}) {
  const file = (sessionId) => {
    if (!validId(sessionId)) {
      throw Object.assign(new Error('Invalid session id'), { status: 400 });
    }
    return path.join(dir, `${sessionId}.json`);
  };

  const readJson = (target) => {
    try {
      return JSON.parse(fs.readFileSync(target, 'utf8'));
    } catch {
      return null;
    }
  };
  const read = (target) => {
    const data = readJson(target);
    return Array.isArray(data) ? data : [];
  };
  const write = (target, data) => {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, target);
  };

  const linksFile = path.join(dir, `${LINKS}.json`);
  const readLinks = () => {
    const data = readJson(linksFile);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  };
  /** `sessionId` and its predecessors, nearest first; a ring ends the walk */
  const chainOf = (sessionId, links = readLinks()) => {
    const ids = [];
    for (let id = sessionId; validId(id) && !ids.includes(id); id = links[id]) ids.push(id);
    return ids;
  };

  // history.jsonl is ~8 MB and polled: parse it once per (mtime, size), off the event loop
  let history = { key: '', result: [] };
  const historyQuestions = async () => {
    if (!historyFile) return [];
    let stat;
    try {
      stat = await fs.promises.stat(historyFile);
    } catch {
      return [];
    }
    const key = `${stat.size}:${stat.mtimeMs}`;
    if (history.key !== key) {
      const result = readTailAsync(historyFile, stat.size).then(
        (text) =>
          jsonLines(text).flatMap((r) => {
            const m = typeof r.display === 'string' && /^\/btw\s+(\S[\s\S]*)$/.exec(r.display);
            if (!m || typeof r.sessionId !== 'string' || !Number.isFinite(r.timestamp)) return [];
            return [
              { sessionId: r.sessionId, question: m[1].trim().slice(0, 4000), at: r.timestamp },
            ];
          }),
        () => []
      );
      history = { key, result }; // the promise is shared by polls that arrive while it reads
    }
    return history.result;
  };

  return {
    /** Entries of `sessionId` and its predecessors, newest first (+ unanswered questions) */
    async list(sessionId) {
      const ids = chainOf(file(sessionId) && sessionId);
      const stored = ids.flatMap((id) => read(file(id))).map((e) => ({ ...e }));
      const questions = (await historyQuestions()).filter((q) => ids.includes(q.sessionId));
      const used = new Set();
      const out = [...stored];
      for (const q of questions.sort((a, b) => a.at - b.at)) {
        let best = null;
        for (const e of stored) {
          if (used.has(e) || !sameQuestion(e.question, q.question)) continue;
          if (!best || Math.abs(e.at - q.at) < Math.abs(best.at - q.at)) best = e;
        }
        if (best) {
          used.add(best);
          best.question = q.question;
          best.at = q.at;
        } else {
          out.push({
            id: `history-${q.at}`,
            question: q.question,
            answer: '',
            more: false,
            at: q.at,
            missing: true,
          });
        }
      }
      return out.sort((a, b) => b.at - a.at);
    },
    /**
     * Adds the entry, or merges it into the same one (here or in a predecessor): id and time of
     * the stored entry stay, the longer answer wins, a stored answer is never cut short. A
     * question asked again gets its own entry, also when the answer is the same.
     */
    async save(sessionId, value) {
      const next = btwEntrySchema.parse(value);
      const own = file(sessionId);
      const questions = await historyQuestions();
      // no await from here on: two saves must not overwrite each other's file
      const ids = chainOf(sessionId);
      const askedAt = Math.max(
        ...questions
          .filter(
            (q) =>
              ids.includes(q.sessionId) &&
              q.at <= next.at &&
              sameQuestion(q.question, next.question)
          )
          .map((q) => q.at)
      );
      const askedAgain = !ids
        .flatMap((id) => read(file(id)))
        .some((e) => sameQuestion(e.question, next.question) && e.at >= askedAt);
      for (const id of ids) {
        const target = file(id);
        const entries = read(target);
        const at = entries.findIndex((e) => (askedAgain ? e.id === next.id : sameEntry(e, next)));
        if (at < 0) continue;
        const old = entries[at];
        const longer = squash(next.answer).length > squash(old.answer).length;
        entries[at] = {
          ...old,
          question:
            old.question.endsWith('…') && !next.question.endsWith('…')
              ? next.question
              : old.question,
          ...(longer && { answer: next.answer, more: next.more }),
        };
        write(target, entries);
        return entries[at];
      }
      const entries = read(own);
      entries.push(next);
      entries.sort((a, b) => b.at - a.at);
      write(own, entries.slice(0, MAX_ENTRIES));
      return next;
    },
    /** `to` continues `from` (a /clear): kept once, never a self or ring link; bad ids are ignored */
    link(from, to) {
      if (!validId(from) || !validId(to) || from === to) return;
      const links = readLinks();
      if (links[to] || chainOf(from, links).includes(to)) return;
      links[to] = from;
      write(linksFile, links);
    },
  };
}
