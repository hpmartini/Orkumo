#!/usr/bin/env node
// Context tabs of a busy workspace for the header evidence (synthetic names), through the real
// route POST /api/contexts. Idempotent: existing names are skipped.
// Usage: node scripts/review/kopf-fixture.mjs [api base, default http://localhost:3681/api]
const base = process.argv[2] || 'http://localhost:3681/api';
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
const names = ['Websites', 'SysAdmin', 'Platform/core-workflow', 'Research OS', 'Gardens', 'Workspace', 'Side projects', 'Open source'];
const { contexts } = await call('GET', '/contexts');
for (const name of names) {
  if (contexts.some((c) => c.name === name)) continue;
  await call('POST', '/contexts', { name, appIds: null });
}
console.log((await call('GET', '/contexts')).contexts.map((c) => c.name).join(', '));
