import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { CircleDot, Code2, Gauge, GitPullRequest, Kanban, Network, Rocket } from 'lucide-react';
import type { AgentsHost, HostView } from '@hpmartini/agents-ui';
import { ConnectedPullRequestsPage } from '@hpmartini/agents-ui/components/AgentsView/PullRequestsPage';
import type { AppConfig } from '../types';
import type { ModeEntry } from '../hooks/useModules';
import { ToolVersions } from './ToolVersions';
import { AgentOverview } from './AgentOverview';
import { AgentMapView } from './AgentMap/AgentMapView';
import { UsageView, UsageCard, SessionsCard } from './UsageView';
import { BoardView } from './BoardView';
import { ConnectedIssuesPage } from './IssuesView';
import { CodeView } from './CodeView';
import { ModuleMode } from './ModuleMount';
import { moduleIcon } from './moduleIcon';

/** Dashboard behind the rocket: on its route and in a split pane */
export function DashboardView({ active, apps }: { active: boolean; apps: AppConfig[] }) {
  const navigate = useNavigate();
  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto pb-20 space-y-8 animate-in fade-in duration-500">
      <h2 className="text-lg font-semibold text-white flex items-center gap-2">
        <Rocket size={18} className="text-blue-400" />
        Dashboard
      </h2>
      <AgentOverview active={active} />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        <SessionsCard active={active} />
        <div className="space-y-8">
          <UsageCard onOpen={() => navigate('/usage')} />
          <ToolVersions apps={apps} />
        </div>
      </div>
    </div>
  );
}

/** Pull requests in a pane: its filters live in the pane, not in the address bar */
function PullsPane() {
  const [params, setParams] = useState(() => new URLSearchParams());
  const update = useCallback(
    (next: (prev: URLSearchParams) => URLSearchParams) => setParams((prev) => next(prev)),
    []
  );
  return <ConnectedPullRequestsPage searchParams={params} setSearchParams={update} />;
}

const icon = (Icon: typeof Rocket) => <Icon size={14} aria-hidden />;

/**
 * Orkumo's modes as views a split pane can show (agents-ui `AgentsHost.views`): the same keys
 * as the routes, so a split on /board opens the board beside an empty pane.
 */
export function useHostViews(
  modes: ModeEntry[],
  apps: AppConfig[]
): Pick<AgentsHost, 'views' | 'renderView'> {
  const views = useMemo<HostView[]>(
    () => [
      { key: 'code', label: 'VS Code', icon: icon(Code2), keywords: 'code editor ide' },
      { key: 'board', label: 'Board', icon: icon(Kanban), keywords: 'tasks kanban' },
      { key: 'issues', label: 'Issues', icon: icon(CircleDot), keywords: 'github' },
      { key: 'pulls', label: 'Pull Requests', icon: icon(GitPullRequest), keywords: 'prs review' },
      { key: 'dashboard', label: 'Dashboard', icon: icon(Rocket), keywords: 'overview home' },
      { key: 'usage', label: 'Usage', icon: icon(Gauge), keywords: 'tokens limits' },
      { key: 'map', label: 'Agent map', icon: icon(Network), keywords: 'orchestrator' },
      ...modes.map((m) => {
        const ModeIcon = moduleIcon(m.icon);
        return { key: m.id, label: m.label, icon: icon(ModeIcon), keywords: m.keywords };
      }),
    ],
    [modes]
  );
  const renderView = useCallback(
    ({ view, visible }: { view: string; paneId: string; visible: boolean }): ReactNode => {
      const fill = (child: ReactNode, scroll = false) => (
        <div className={`h-full min-h-0 flex flex-col ${scroll ? 'overflow-auto' : ''}`}>
          {child}
        </div>
      );
      switch (view) {
        case 'dashboard':
          return fill(<DashboardView active={visible} apps={apps} />, true);
        case 'usage':
          return fill(<UsageView active={visible} />, true);
        case 'map':
          return fill(<AgentMapView active={visible} />);
        case 'board':
          return fill(<BoardView active={visible} />);
        case 'code':
          return fill(<CodeView active={visible} apps={apps} />);
        case 'issues':
          return fill(<ConnectedIssuesPage active={visible} />);
        case 'pulls':
          return fill(<PullsPane />);
        default:
          // A module mode; a `rail` mode shows its main area here, its rail stays on its route
          return modes.some((m) => m.id === view)
            ? fill(<ModuleMode id={view} active={visible} inPane />)
            : null;
      }
    },
    [apps, modes]
  );
  return { views, renderView };
}
