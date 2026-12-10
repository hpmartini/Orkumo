/**
 * AC-1 / AC-5 on the real path: a running Orkumo server (real `claude agents`, real process table) whose
 * POSTFACH_DB points at a COPY of the Postfach DB. Skipped unless both are given:
 *
 *   AGENT_MAP_SERVER=http://127.0.0.1:3199 AGENT_MAP_DB=/tmp/copy/postfach.db bunx vitest run test/agentMap.real.test.js
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { describe, expect, it } from 'vitest';

const server = process.env.AGENT_MAP_SERVER;
const dbPath = process.env.AGENT_MAP_DB;

// data = DB file plus WAL (absent = empty); -shm is the shared-memory index every reader maps
const sum = () =>
  [dbPath, `${dbPath}-wal`]
    .map((f) =>
      crypto
        .createHash('sha256')
        .update(fs.existsSync(f) ? fs.readFileSync(f) : '')
        .digest('hex')
    )
    .join(',');

const get = async (p) => {
  const res = await fetch(`${server}${p}`);
  expect(res.status).toBe(200);
  return res.json();
};

describe.skipIf(!server || !dbPath)('agent map against the real server (AC-1, AC-5)', () => {
  it('shows Node_0 = this machine with GD → website/app/main → workers → sub-agents from real data, DB unchanged', async () => {
    const before = sum();
    const map = await get('/api/agents/hierarchy');
    const { sessions } = await get('/api/agents');
    // a second and third read: polling must not write either
    await get('/api/agents/hierarchy');
    await get('/api/agents/hierarchy');
    expect(sum()).toBe(before);

    expect(map.sources.postfach).toBe('ok');
    expect(map.nodes.map((n) => n.id)).toEqual(['Node_0']); // no placeholder for machines without data
    const node = map.nodes[0];
    expect(node.host).toBe(os.hostname());
    expect(node.coordinator.role).toBe('general-director');
    const ids = new Set(sessions.map((s) => s.id));
    expect(ids.has(node.coordinator.id)).toBe(true);
    const domains = node.domains.filter((d) => d.id).map((d) => d.id);
    expect(domains.slice(0, 3)).toEqual(['website', 'app', 'main']);
    for (const d of node.domains.filter((x) => x.orchestrator)) {
      expect(d.orchestrator.role).toBe(`${d.id}-orchestrator`);
      expect(ids.has(d.orchestrator.id)).toBe(true);
    }

    // every worker is backed by the DB copy (reports up / job down) or a running `mw start` process
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const workers = node.domains.flatMap((d) => d.workers.map((w) => ({ w, d })));
    expect(workers.length).toBeGreaterThan(0);
    for (const { w, d } of workers) {
      const backed =
        w.kind === 'process' ||
        db
          .prepare(
            `SELECT count(*) n FROM nachricht WHERE (lower(von)=lower(?) AND typ IN ('STATUS','BLOCKER','FERTIG'))
               OR (lower(an)=lower(?) AND typ='AUFTRAG')`
          )
          .get(w.id, w.id).n > 0;
      expect(backed, `${w.name} under ${d.id}`).toBe(true);
      expect(['working', 'blocked', 'done', null]).toContain(w.state);
      for (const s of w.subagents) expect(s.kind).toBe('subagent');
    }
    db.close();
    expect(sum()).toBe(before);

    fs.writeFileSync(
      process.env.AGENT_MAP_OUT ?? `${os.tmpdir()}/agent-map-ac1.json`,
      JSON.stringify(
        {
          node: node.id,
          host: node.host,
          coordinator: node.coordinator.name,
          domains: node.domains.map((d) => ({
            domain: d.id ?? 'no domain',
            orchestrator: d.orchestrator?.name ?? null,
            workers: d.workers.map(
              (w) => `${w.name} [${w.state ?? 'unknown'}] ${w.subagents.length} sub-agents`
            ),
          })),
          checksum: before,
        },
        null,
        2
      )
    );
  });
});
