/**
 * A session's /btw answers. Claude Code shows them only as a TUI overlay (not in the transcript;
 * history.jsonl keeps the question alone), so the UI reads them from the pane's screen and saves
 * them here: one JSON file per session, one entry per question, updated by id as the user scrolls.
 */
import fs from 'fs';
import path from 'path';
import { z } from 'zod';

const MAX_ENTRIES = 200;
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;

export const btwEntrySchema = z.object({
  id: z.string().min(1).max(64),
  question: z.string().min(1).max(4000),
  answer: z.string().max(200_000),
  /** More answer below what was seen (the overlay's ↓) */
  more: z.boolean(),
  at: z.number().int().nonnegative(),
});

export function createBtwStore(dir) {
  const file = (sessionId) => {
    if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) {
      throw new Error('Invalid session id');
    }
    return path.join(dir, `${sessionId}.json`);
  };

  const read = (target) => {
    try {
      const data = JSON.parse(fs.readFileSync(target, 'utf8'));
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  };

  return {
    /** Entries of `sessionId`, newest first */
    list(sessionId) {
      return read(file(sessionId)).sort((a, b) => b.at - a.at);
    },
    /** Adds the entry or replaces the one with its id */
    save(sessionId, value) {
      const target = file(sessionId);
      const next = btwEntrySchema.parse(value);
      const entries = read(target).filter((e) => e.id !== next.id);
      entries.push(next);
      entries.sort((a, b) => b.at - a.at);
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${target}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(entries.slice(0, MAX_ENTRIES)));
      fs.renameSync(tmp, target);
      return next;
    },
  };
}
