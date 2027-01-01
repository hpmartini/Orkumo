/**
 * Orchestrator marks and roles per instance (#364). The view keeps one set of settings, this
 * machine's; `orchestrators` and `orchestratorRoles` in it name sessions, and a peer's session is
 * marked in the peer's own settings. Reading adds the marks of every instance the page shows,
 * writing sends each mark to the instance of its session.
 */
import type { AgentViewSettings } from '@hpmartini/agents-ui/types';
import { API_BASE_URL } from '../utils/apiConfig';
import { peerTargets, pinnedTarget } from '../utils/agentTarget';

type Marks = Pick<AgentViewSettings, 'orchestrators' | 'orchestratorRoles'> & { revision?: string };

/** A peer that does not answer must not hold up this machine's settings */
const PEER_TIMEOUT_MS = 5000;
/** target → its marks as last read */
const peers = new Map<string, Marks>();

async function ask(target: string, body?: Marks): Promise<Marks> {
  const res = await fetch(`${API_BASE_URL}${target}/settings/agent-view`, {
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(PEER_TIMEOUT_MS),
    ...(body && { method: 'PUT', body: JSON.stringify(body) }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error(data?.error || `${res.status} ${res.statusText}`);
  const marks = {
    orchestrators: data.orchestrators ?? [],
    orchestratorRoles: data.orchestratorRoles ?? {},
    revision: data.revision,
  };
  peers.set(target, marks);
  return marks;
}

/** Instance a mark belongs to: where its session was listed, else the peer that has it, else here */
const ownerOf = (key: string): string =>
  pinnedTarget(key) ??
  [...peers].find(
    ([, m]) => m.orchestrators.includes(key) || key in (m.orchestratorRoles ?? {})
  )?.[0] ??
  '';

const marksOf = (target: string, all: Partial<Marks>): Partial<Marks> => ({
  ...(all.orchestrators && {
    orchestrators: all.orchestrators.filter((key) => ownerOf(key) === target),
  }),
  ...(all.orchestratorRoles && {
    orchestratorRoles: Object.fromEntries(
      Object.entries(all.orchestratorRoles).filter(([key]) => ownerOf(key) === target)
    ),
  }),
});

function merged(own: AgentViewSettings): AgentViewSettings {
  const all = [marksOf('', own), ...[...peers].map(([target, marks]) => marksOf(target, marks))];
  return {
    ...own,
    orchestrators: [...new Set(all.flatMap((m) => m.orchestrators ?? []))],
    orchestratorRoles: Object.assign({}, ...all.map((m) => m.orchestratorRoles)),
  };
}

/** `own` (this machine's settings) with the marks of every peer shown; an unreachable one keeps its last */
export async function readMarks(own: AgentViewSettings): Promise<AgentViewSettings> {
  await Promise.all(peerTargets().map((target) => ask(target).catch(() => null)));
  return merged(own);
}

/** Saves `change`: a peer's marks there, the rest through `saveOwn`; resolves with the merged settings */
export async function writeMarks(
  change: Partial<AgentViewSettings>,
  saveOwn: (own: Partial<AgentViewSettings>) => Promise<AgentViewSettings>
): Promise<AgentViewSettings> {
  if (!change.orchestrators && !change.orchestratorRoles) return merged(await saveOwn(change));
  for (const target of peerTargets()) {
    const wanted = marksOf(target, change);
    const known = peers.get(target);
    const before = known ?? (await ask(target).catch(() => null));
    // not reachable and nothing of it was touched: nothing to save there
    if (!before && !wanted.orchestrators?.length) continue;
    if (!before) await ask(target);
    const base = before ?? peers.get(target)!;
    const next: Marks = {
      ...base,
      ...wanted,
      // marks the view had not read yet were not taken away by this change
      ...(!known && {
        orchestrators: [...new Set([...base.orchestrators, ...(wanted.orchestrators ?? [])])],
        orchestratorRoles: { ...base.orchestratorRoles, ...wanted.orchestratorRoles },
      }),
    };
    const same = (key: 'orchestrators' | 'orchestratorRoles') =>
      JSON.stringify(next[key]) === JSON.stringify(base[key]);
    if (!same('orchestrators') || !same('orchestratorRoles')) await ask(target, next);
  }
  return merged(await saveOwn({ ...change, ...marksOf('', change) }));
}

/** For tests */
export const resetMarks = (): void => peers.clear();
