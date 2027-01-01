/**
 * Agent target (#220): which Orkumo instance the AgentsView talks to. '' is this machine; a
 * module (docs/MODULES.md, `host.setAgentTarget`) sets an API prefix like
 * `/modules/mesh/peer/<host>`, and every `/api/agents/*` call and the agent PTY WebSocket then go
 * to `/api<prefix>/agents/*` and `/api<prefix>/pty` on the local server, which relays them.
 *
 * Each session id remembers the target it was first seen on, so an open tab keeps talking to
 * its instance after the picker switches elsewhere.
 */
import { useSyncExternalStore } from 'react';
import { API_BASE_URL, getWsUrl } from './apiConfig';
// Only module routes: a target can never point the client at a host route or another origin
import { MODULE_PREFIX_RE as TARGET_RE } from './backendTarget';

let current = '';
const listeners = new Set<() => void>();
const pinned = new Map<string, string>();

export function isAgentTarget(target: unknown): target is string {
  return target === '' || (typeof target === 'string' && TARGET_RE.test(target));
}

export function getAgentTarget(): string {
  return current;
}

/** Switches the picker; ignores anything that is not '' or a module prefix */
export function setAgentTarget(target: string): void {
  if (!isAgentTarget(target) || target === current) return;
  current = target;
  listeners.forEach((l) => l());
}

export function subscribeAgentTarget(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAgentTarget(): string {
  return useSyncExternalStore(subscribeAgentTarget, getAgentTarget);
}

/**
 * A terminal's row id is its process id, so two machines can list the same one. A peer's gets its
 * instance appended (`interactive-4711@/modules/mesh/peer/laptop`): one id, one session, also as a
 * tab or a key in the page, and it names its instance after a reload. Job ids, transcript uuids and
 * pane ids are random and stay as they are. API paths and bodies carry the peer's own id (`serverId`).
 */
const PID_ROW = /^interactive-\d{1,7}$/;
export const rowIdOn = (id: string, target: string): string =>
  target && PID_ROW.test(id) ? `${id}@${target}` : id;

/** The id as the session's own instance knows it */
export const serverId = (id: string): string => id.replace(/@\/modules\/.*$/, '');

/** First target an id was seen on wins: a later list from another instance never moves a tab */
export function pinTarget(id: string, target: string): void {
  if (id && !pinned.has(id)) pinned.set(id, target);
}

/** Target a session, pane or chat id was seen on; undefined when it was not */
export function pinnedTarget(id: string): string | undefined {
  const named = id.slice(serverId(id).length + 1);
  return named && isAgentTarget(named) ? named : pinned.get(id);
}

/** Instances other than this machine whose sessions the page shows */
export const peerTargets = (): string[] => [
  ...new Set([...pinned.values(), current].filter(Boolean)),
];

/** Target of a session/chat id; ids never seen (new dispatch, `dispatch` path words) use the current one */
export function targetOf(id: string): string {
  return pinnedTarget(id) ?? current;
}

// `/agents/<id>/...` and `/agents/chat/<id>/...`
const ID_IN_PATH = /^\/agents\/(?:chat\/(?=[^/?]+\/|[^/?]+$))?([^/?]+)/;

/**
 * Full URL of an `/agents...` API path on the instance its session belongs to: `id`, else the id
 * in the path, else the current target
 */
export function agentApiUrl(path: string, id = ID_IN_PATH.exec(path)?.[1]): string {
  const target = id ? targetOf(decodeURIComponent(id)) : current;
  return `${API_BASE_URL}${target}${path.replace(/%40%2Fmodules%2F[^/?&]*/g, '')}`;
}

/** PTY WebSocket URL for a session's pane */
export function agentWsUrl(id: string): string {
  return getWsUrl(`/api${targetOf(id)}/pty`);
}

/** For tests */
export function resetAgentTarget(): void {
  current = '';
  pinned.clear();
  listeners.forEach((l) => l());
}
