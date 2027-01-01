/**
 * Orkumo's transport for the agents view of `@hpmartini/agents-ui`: the API clients in
 * `agentsApi` / `orchestratorApi`, grouped by capability, plus the PTY WebSocket and the local
 * file / Ghostty endpoints. Orkumo has every capability.
 */
import type {
  AgentsTransport,
  OpenFileOptions,
  PtyAttachRequest,
  PtySpawnRequest,
} from '@hpmartini/agents-ui';
import { ATTACHMENT_EXTENSIONS } from '../config/limits.js';
import { API_BASE_URL, getWsUrl, isOwnerClient } from '../utils/apiConfig';
import {
  agentWsUrl,
  getAgentTarget,
  pinTarget,
  serverId,
  targetOf,
  useAgentTarget,
} from '../utils/agentTarget';
import type { AgentSession } from '@hpmartini/agents-ui/types';
import * as api from './agentsApi';
import {
  createThread,
  fetchOrchestratorRoles,
  fetchOrchestratorWorkspace,
  fetchThreads,
  startOrchestrator,
  undoTidy,
  updateThread,
} from './orchestratorApi';

/**
 * PTY WebSocket URL for `claude attach <id>` (or a harness started with `cliArgs`), on the
 * instance the session runs on (#220)
 */
export function buildAttachUrl(
  sessionId: string,
  cwd: string,
  cols: number,
  rows: number,
  cliArgs: string[] = ['attach', serverId(sessionId)],
  command: NonNullable<AgentSession['ptyCommand']> = 'claude',
  /** The pane came back by itself: the server must not start an agent that was stopped meanwhile */
  reconnect = false
): string {
  const ptySession = `agent-${serverId(sessionId)}-${Date.now()}`;
  const args = encodeURIComponent(JSON.stringify(cliArgs));
  return `${agentWsUrl(sessionId)}?sessionId=${ptySession}&cwd=${encodeURIComponent(cwd)}&cols=${cols}&rows=${rows}&command=${command}&args=${args}${reconnect ? '&reconnect=1' : ''}`;
}

/** PTY WebSocket URL for a plain shell in `cwd` (#207): no command, so the server starts its default shell */
/** `id`: the shell pane's id (stable, never reused): the server hands back the shell still running under it */
export function buildShellUrl(cwd: string, cols: number, rows: number, id?: string): string {
  const sessionId = id ?? `shell-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${getWsUrl('/api/pty')}?sessionId=${encodeURIComponent(sessionId)}&cwd=${encodeURIComponent(cwd)}&cols=${cols}&rows=${rows}`;
}

/** POST a local (never agent-targeted) endpoint; throws the server's `error` text */
async function postLocal(path: string, body: unknown): Promise<Record<string, unknown> | null> {
  const res = await fetch(`${API_BASE_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok)
    throw Object.assign(new Error(data?.error || res.statusText), { status: res.status });
  return data;
}

/** Part of the requests since the agents-ui version this app pins next */
type Reconnect = { reconnect?: boolean };

export const orkumoTransport: AgentsTransport = {
  agents: {
    fetchAgents: api.fetchAgents,
    subscribeToAgents: api.subscribeToAgents,
    dispatchAgent: api.dispatchAgent,
    stopAgent: api.stopAgent,
  },
  settings: {
    fetchAgentViewSettings: api.fetchAgentViewSettings,
    updateAgentViewSettings: api.updateAgentViewSettings,
  },
  pty: {
    attach: ({ id, cwd, cols, rows, reconnect }: PtyAttachRequest & Reconnect) =>
      new WebSocket(buildAttachUrl(id, cwd, cols, rows, undefined, undefined, reconnect)),
    // Client-side sessions (harness starts, --session-id/--resume/--continue/--cloud)
    spawn: ({ id, cwd, cols, rows, command, args, reconnect }: PtySpawnRequest & Reconnect) =>
      new WebSocket(buildAttachUrl(id, cwd, cols, rows, args, command, reconnect)),
    shell: ({ cwd, cols, rows, id }) => new WebSocket(buildShellUrl(cwd, cols, rows, id)),
  },
  manage: {
    renameAgent: api.renameAgent,
    pinAgent: api.pinAgent,
    reorderAgents: api.reorderAgents,
    removeAgent: api.removeAgent,
    respawnAgent: api.respawnAgent,
    fetchAgentsRawJson: api.fetchAgentsRawJson,
  },
  daemon: {
    respawnAllAgents: api.respawnAllAgents,
    stopAgentDaemon: api.stopAgentDaemon,
  },
  messaging: {
    replyToAgent: api.replyToAgent,
    sendToPane: api.sendToPane,
    stopPane: api.stopPane,
    withdrawHeld: api.withdrawHeld,
    // the server lets only the app itself withdraw: no button where the owner cannot be proven
    canWithdrawHeld: isOwnerClient,
    startHandoffReset: api.startHandoffReset,
    fetchHandoffReset: api.fetchHandoffReset,
    cancelHandoffReset: api.cancelHandoffReset,
  },
  contexts: { fetchAgentContexts: api.fetchAgentContexts },
  discovery: {
    fetchAgentRepos: api.fetchAgentRepos,
    fetchSubagents: api.fetchSubagents,
    fetchAgentCommands: api.fetchAgentCommands,
    fetchHarnesses: api.fetchHarnesses,
    fetchHarnessModels: api.fetchHarnessModels,
  },
  history: { fetchPastSessions: api.fetchPastSessions },
  cloud: { openCloudSession: api.openCloudSession },
  logs: { fetchAgentLogs: api.fetchAgentLogs },
  uploads: {
    uploadAttachment: api.uploadAttachment,
    agentImageUrl: api.agentImageUrl,
    attachmentExtensions: ATTACHMENT_EXTENSIONS,
  },
  chat: {
    openTranscriptView: api.openTranscriptView,
    subscribeToChat: api.subscribeToChat,
    fetchChatHistory: api.fetchChatHistory,
    fetchChatStatus: api.fetchChatStatus,
    fetchChatFiles: api.fetchChatFiles,
    fetchChatDirs: api.fetchChatDirs,
    fetchChatShell: api.fetchChatShell,
    chatImageUrl: api.chatImageUrl,
  },
  artifacts: {
    fetchChatArtifacts: api.fetchChatArtifacts,
    fetchChatArtifactContent: api.fetchChatArtifactContent,
    fetchBtw: api.fetchBtw,
    saveBtw: api.saveBtw,
  },
  servers: {
    fetchOrphanServers: api.fetchOrphanServers,
    stopOrphanServer: api.stopOrphanServer,
    fetchServerStats: api.fetchServerStats,
  },
  orchestrator: { fetchOrchestratorRoles, fetchOrchestratorWorkspace, startOrchestrator },
  threads: { fetchThreads, createThread, updateThread, undoTidy },
  files: {
    // VS Code via /files/open-in-editor, the default app or Finder via /files/open (#188)
    openFile: async (path: string, cwd: string, options: OpenFileOptions = {}) => {
      const { editor = false, reveal = false, line, col, candidates } = options;
      const body = await postLocal(`/files/${editor ? 'open-in-editor' : 'open'}`, {
        path,
        cwd,
        ...(reveal ? { reveal } : { line, col, candidates }),
      });
      return { action: typeof body?.action === 'string' ? body.action : undefined };
    },
  },
  ghostty: {
    openInGhostty: async (request) => {
      await postLocal('/terminal/ghostty/open', request);
    },
  },
  targets: { useAgentTarget, getAgentTarget, targetOf, pinTarget },
};
