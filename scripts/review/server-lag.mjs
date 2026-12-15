// Event loop lag of the server's heavy paths on this machine's own transcripts (read-only).
// Usage: DEVORBIT_DATA_PATH=<empty dir> node scripts/review/server-lag.mjs <repo root to measure>
// Prints sizes and times only, never paths or content.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const root = path.resolve(process.argv[2] ?? '.');
const load = (file) => import(path.join(root, 'server/services', file));
const { viewSession, stopChat } = await load('chatService.js');
const { createSearchIndex, searchRoots } = await load('globalSearch.js');
const { readSubagents } = await load('agentHierarchy.js');

const projects = path.join(os.homedir(), '.claude/projects');
const transcripts = execFileSync(
  'find',
  [projects, '-maxdepth', '2', '-name', '*.jsonl', '-size', '+10M'],
  { encoding: 'utf8', maxBuffer: 1 << 26 }
)
  .trim()
  .split('\n')
  .map((file) => ({ file, sid: path.basename(file, '.jsonl'), size: fs.statSync(file).size }))
  .sort((a, b) => b.size - a.size);
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'lag-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const mb = (bytes) => Math.round(bytes / 1e6);

async function measure(name, run) {
  let last = performance.now();
  let worst = 0;
  const beat = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - last - 10);
    last = now;
  }, 10);
  await sleep(100);
  const cpu = process.cpuUsage();
  const info = await run();
  await sleep(300);
  clearInterval(beat);
  const used = process.cpuUsage(cpu);
  console.log(
    JSON.stringify({
      name,
      worstLagMs: Math.round(worst),
      cpuMs: Math.round((used.user + used.system) / 1000),
      rssMB: mb(process.memoryUsage().rss),
      info,
    })
  );
}

async function openViews(picked) {
  const ids = picked.map(
    ({ sid }) =>
      viewSession(
        { harness: 'claude', sessionId: sid, cwd },
        {
          allowedDirs: [cwd],
          transcriptDir: projects,
          listCommands: async () => [],
          listAgents: async () => [],
        }
      ).id
  );
  await sleep(6000);
  ids.forEach((id) => stopChat(id));
  return { mb: mb(picked.reduce((sum, { size }) => sum + size, 0)) };
}

await measure('1 view, largest transcript', () => openViews(transcripts.slice(0, 1)));
await measure('8 views at once', () => openViews(transcripts.slice(2, 10)));
const index = createSearchIndex({ roots: searchRoots(process.env) });
await measure('search refresh, cold', async () => {
  await index.refresh();
  const { docs, cachedFiles } = index.stats();
  return { docs, cachedFiles };
});
await measure('search refresh, warm', async () => void (await index.refresh()));
await measure('sub-agents of 20 sessions', async () => {
  const found = await readSubagents(transcripts.slice(0, 20).map(({ sid }) => sid));
  return Object.values(found).flat().length;
});
process.exit(0);
