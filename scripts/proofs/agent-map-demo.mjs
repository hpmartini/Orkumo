/**
 * Neutral demo input for the public proof screenshots (`agent-map-e2e.cjs --demo`): invented agents, topics and
 * host, run through the real derivation (`buildHierarchy`). Never used by the app itself.
 */
const MIN = 60_000;

export function demoInput(now = Date.now()) {
  const at = (minAgo) => new Date(now - minAgo * MIN).toISOString();
  const session = (id, name, state, minAgo, extra = {}) => ({
    id,
    name,
    state,
    startedAt: now - minAgo * MIN,
    updatedAt: now - 2 * MIN,
    sessionIds: [`${id}-0000-4000-8000-000000000000`],
    ...extra,
  });
  const msg = (id, minAgo, von, an, typ, thema) => ({ id, ts: at(minAgo), von, an, typ, thema });

  return {
    host: 'demo-mac',
    now,
    domainRoles: ['website-orchestrator', 'app-orchestrator', 'main-orchestrator'],
    sessions: [
      session('c0000001', 'General-Director', 'working', 300, {
        respawnFlags: ['--name', 'General-Director'],
        detail: 'Plans the next release',
      }),
      session('d0000001', 'Website-Orchestrator', 'working', 240, { detail: 'Landing page refresh' }),
      session('d0000002', 'App-Orchestrator', 'blocked', 260, {
        detail: 'Waiting for a merge decision',
      }),
      session('d0000003', 'Main-Orchestrator', 'working', 200, { result: 'Weekly cleanup done' }),
      session('e0000001', 'Echo', 'working', 90),
      session('e0000002', 'Foxtrot', 'done', 150),
    ],
    messages: [
      msg(1, 180, 'd0000001', 'ALPHA', 'AUFTRAG', 'demo-hero-section'),
      msg(2, 20, 'ALPHA', 'd0000001', 'STATUS', 'demo-hero-section'),
      msg(3, 170, 'd0000002', 'BRAVO', 'AUFTRAG', 'demo-settings-page'),
      msg(4, 30, 'BRAVO', 'd0000002', 'BLOCKER', 'demo-settings-page'),
      msg(5, 160, 'd0000002', 'CHARLIE', 'AUFTRAG', 'demo-export-csv'),
      msg(6, 40, 'CHARLIE', 'd0000002', 'FERTIG', 'demo-export-csv'),
      msg(7, 90, 'd0000002', 'e0000001', 'AUFTRAG', 'demo-search-index'),
      msg(8, 150, 'd0000003', 'e0000002', 'AUFTRAG', 'demo-dependency-update'),
      msg(9, 60, 'e0000002', 'd0000003', 'FERTIG', 'demo-dependency-update'),
      msg(10, 50, 'GOLF', 'c0000001', 'BLOCKER', 'demo-access-request'),
    ],
    processes: [
      {
        pid: 4242,
        sessionId: '00000000-0000-4000-8000-00000000000d',
        name: 'DELTA',
        parent: 'd0000002',
        startedAt: now - 25 * MIN,
      },
    ],
    subagents: {
      '00000000-0000-4000-8000-00000000000d': [
        { id: 's1', description: 'Review round 1', agentType: 'reviewer', startedAt: now - 12 * MIN, updatedAt: now - MIN, ended: false },
        { id: 's2', description: 'Explore test setup', agentType: 'Explore', startedAt: now - 20 * MIN, updatedAt: now - 15 * MIN, ended: true },
      ],
      'e0000001-0000-4000-8000-000000000000': [
        { id: 's3', description: 'Index benchmark', agentType: 'general-purpose', startedAt: now - 30 * MIN, updatedAt: now - MIN, ended: false },
      ],
    },
  };
}
