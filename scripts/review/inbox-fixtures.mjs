#!/usr/bin/env node
/**
 * Fixture info messages for a dev server's inbox, sent through the real route
 * (`POST /api/agents/panes/:paneId/message`, level info), for screenshots and the browser check.
 * Invented texts, no real messages. The pane is marked orchestrator first: only an orchestrator
 * keeps info messages. Senders are rows the server lists (their names come from the server).
 * Usage: node scripts/review/inbox-fixtures.mjs <api base, e.g. http://localhost:3199/api> <pane id> [sender id…]
 */
const [base, paneId, ...senders] = process.argv.slice(2);
if (!base || !paneId) {
  console.error('usage: inbox-fixtures.mjs <api base> <pane id> [sender id…]');
  process.exit(2);
}
const origin = new URL(base).origin;
const call = async (method, path, body) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(data)}`);
  return data;
};

const view = await call('GET', '/settings/agent-view');
await call('PUT', '/settings/agent-view', {
  revision: view.revision,
  orchestrators: [...new Set([...(view.orchestrators ?? []), paneId])],
  // a dev server over the host's sessions must not respawn the real main agent
  mainAgent: { ...view.mainAgent, keepAlive: false },
});

const s = (i) => (senders.length ? senders[i % senders.length] : null);
const items = [
  [
    s(0),
    'APPOR: rc.103 ist veröffentlicht, Thread-Panel drin.\n\n- Release: https://github.com/example/orkumo/releases/tag/rc.103\n- Bericht: `~/MAGOS/system/runs/handoff/orkumo-inbox-komfort.md`\n\nNächster Schritt: **rc.104** nach Merge von #391.',
  ],
  [
    s(1),
    'STATUS: THRD AC-4-PR steht – Suite 1111/1111 grün.\n\nGeändert: components/PaneMailbox.tsx und server/services/agentMailbox.js',
  ],
  [
    s(2),
    'GD: Screenshots liegen unter /tmp/inbox-dev-data, drei Varianten.\n\n| Variante | Kontrast |\n| --- | --- |\n| A | 7.1 |\n| B | 5.4 |',
  ],
  [
    s(0),
    'APPOR: THRD stellt #389 auf v0.4.69 um, Meldung folgt. agents-ui #34 (Hotfix) wartet weiter auf deinen Merge.',
  ],
  [
    s(3),
    'FERTIG: NOVH Nachrichten-Overhead – PR https://github.com/example/orkumo/pull/388 grün, Review ohne Befund.',
  ],
  [
    s(1),
    'THRD: Zwischenstand – Panel rendert, Tastatur fehlt noch. Siehe docs/agents/feature-map.md',
  ],
  [
    s(0),
    'APPOR: Retro §9 ist vergeben. Nr. 1 und 2 macht Worker RSG, Vertrag briefings/2026-12-07-retro.md.',
  ],
  [
    s(2),
    '[Thread: MAGOS home · Logo-Varianten]\nGD: Logo-Entwurf 2 fertig, *dunkle* Variante ergänzt.',
  ],
  [
    s(3),
    'NOVH: Messung – Overhead pro Meldung 1.2 kB statt 4.8 kB.\n\n```\nvorher 4812 B\nnachher 1203 B\n```',
  ],
  [
    s(0),
    'APPOR: ARCH-Bericht liegt auf MAGOS main (system/runs/handoff/agentic-factory-abgleich.md), nicht gepusht.',
  ],
  [s(1), 'STATUS: THRD läuft (Goal gesetzt, 40 Turns).'],
  [null, 'Wartungshinweis ohne Absender: Index neu aufgebaut.'],
  [s(0), 'APPOR: Wochenrückblick – 12 PRs gemergt, 3 offen.'],
  [s(2), 'GD: Alte Entwürfe archiviert, nichts gelöscht.'],
].reverse(); // oldest first, so the list shows them newest first

for (const [from, text] of items) {
  const r = await call('POST', `/agents/panes/${encodeURIComponent(paneId)}/message`, {
    text,
    level: 'info',
    ...(from ? { from } : {}),
  });
  if (r.kept !== 'mailbox') throw new Error(`not kept: ${JSON.stringify(r)}`);
}
console.log(`${items.length} info messages for ${paneId}`);
