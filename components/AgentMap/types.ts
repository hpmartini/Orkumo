/** Shape of GET /api/agents/hierarchy (server/services/agentHierarchy.js); null = unknown */
export type MapState = 'working' | 'blocked' | 'done';

export interface MapCard {
  key: string;
  kind: 'session' | 'process' | 'postfach' | 'subagent';
  id: string;
  name: string | null;
  role: string | null;
  state: MapState | null;
  topic: string | null;
  startedAt: number | null;
  /** null while running */
  endedAt: number | null;
  updatedAt: number | null;
  /** agent id for /agents?attach=, null = no pane */
  attachId: string | null;
  noPaneReason: string | null;
}

export interface MapWorker extends MapCard {
  subagents: MapCard[];
}

export interface MapDomain {
  /** null = workers reporting straight to the coordinator ("no domain") */
  id: string | null;
  label: string;
  orchestrator: MapCard | null;
  workers: MapWorker[];
}

export interface MapNode {
  id: string;
  host: string;
  local: boolean;
  clusterCoordinator: boolean;
  coordinator: MapCard | null;
  domains: MapDomain[];
}

export interface AgentMap {
  generatedAt: number;
  nodes: MapNode[];
  sources: { postfach?: string; processes?: string };
}
