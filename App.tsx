import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  BrowserRouter,
  HashRouter,
  Navigate,
  Routes,
  Route,
  useNavigate,
  useLocation,
  useSearchParams,
} from 'react-router-dom';
import {
  AgentsProvider,
  AgentsView,
  runWorkspaceCommand,
  useHost,
  useTransport,
  type AgentsHost,
  type AgentsPrefill,
} from '@hpmartini/agents-ui';
import { isElectron, isNativeApp } from './utils/apiConfig';
import { Bot, Rocket } from 'lucide-react';
import { PassThroughToaster } from './components/PassThroughToaster';
import { UpdateBanner } from './components/UpdatesSection';
import { ErrorBoundary, AdminPanel, TitleBar, LoadingSkeleton } from './components';
import { ViewBoundary } from './components/ViewBoundary';
import { ModuleSlot, AgentsRailSlot } from './components/ModuleSlot';
import { ModeSwitcher } from './components/ModeSwitcher';
import { moduleIcon } from './components/moduleIcon';
import { OrkumoAgentsProvider } from './components/AgentsHost';
import { GlobalSearchProvider } from './components/GlobalSearch/GlobalSearchProvider';
import { InstructDialog } from './components/InstructDialog';
import { paneModeHost, usePaneModes } from './components/PaneModeActions';
import { BackendBar } from './components/BackendBar';
import { ModuleMode, type ModeShell } from './components/ModuleMount';
import { CockpitPanel } from './components/CockpitPanel';
import { useStoredToggle } from '@hpmartini/agents-ui/hooks/useStoredToggle';
import { isAgentTarget, setAgentTarget } from './utils/agentTarget';
import { keepFocusFromHiddenFrames } from './utils/hiddenFrameFocus';
import {
  modeCommands,
  reloadModulesWithToast,
  useModulesState,
  type ModeEntry,
} from './hooks/useModules';
import { useApps } from './hooks';
import { AgentMapView } from './components/AgentMap/AgentMapView';
import { UsageView } from './components/UsageView';
import { DashboardView, useHostViews } from './components/HostViews';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import {
  CommandPaletteProvider,
  useCommandPalette,
  useRegisterCommands,
} from './components/CommandPalette';
import type { PaletteCommand } from './utils/commandPalette';
import { codeUrl } from './utils/codeTarget';
import { PROJECT_SETTINGS_EVENT } from './components/ProjectsSettings';
import { KeyboardShortcuts } from './types';

import { BoardView } from './components/BoardView';
import { ConnectedPullRequestsPage } from '@hpmartini/agents-ui/components/AgentsView/PullRequestsPage';
import { ConnectedIssuesPage } from './components/IssuesView';
import { CodeView } from './components/CodeView';
import { useLinkBrowserTabs } from './hooks/useLinkBrowserTabs';
import {
  getLinkKeys,
  installAnchorInterception,
  openLink,
  setLinkKeys,
  setLinkTarget,
} from '@hpmartini/agents-ui/utils/links';

const HOST_TABS = ['dashboard', 'usage', 'agents', 'map', 'board', 'issues', 'code', 'pulls'];

function AppContent() {
  const navigate = useNavigate();
  const location = useLocation();

  // Modes of loaded modules (docs/MODULES.md) live at /<id> next to the host routes
  const { modules, ready: modulesReady } = useModulesState();
  const cockpitAvailable = modules.some(({ id, ui }) => id === 'cockpit' && ui);
  const [cockpitOpen, toggleCockpit] = useStoredToggle('orkumo.cockpit.open');
  useEffect(() => keepFocusFromHiddenFrames(), []);

  useEffect(() => {
    if (!cockpitAvailable) return;
    const shortcut = (event: KeyboardEvent) => {
      if (
        !(event.metaKey || event.ctrlKey) ||
        !event.shiftKey ||
        event.altKey ||
        event.repeat ||
        event.code !== 'KeyY' ||
        event.defaultPrevented
      )
        return;
      event.preventDefault();
      toggleCockpit();
    };
    window.addEventListener('keydown', shortcut, true);
    return () => window.removeEventListener('keydown', shortcut, true);
  }, [cockpitAvailable, toggleCockpit]);
  const modes = useMemo<ModeEntry[]>(
    () => modules.flatMap((m) => (m.ui && m.mode ? [{ id: m.id, ...m.mode }] : [])),
    [modules]
  );
  // Module UIs at the "Agents" label (docs/MODULES.md, "Slots"), e.g. the mesh instance picker
  const railSlots = useMemo(
    () => modules.filter((m) => m.ui && m.slot === 'agents-rail').map((m) => m.id),
    [modules]
  );
  const segment = location.pathname.slice(1);
  const knownRoute = HOST_TABS.includes(segment) || modes.some((m) => m.id === segment);
  // Unknown paths are redirected below once modules are known; until then show the agents view
  const activeTab = knownRoute ? segment : 'agents';
  const { apps, loading, settings, refreshApps } = useApps();

  // Element in the title bar the agent tab strip renders into
  const [tabsOutlet, setTabsOutlet] = useState<HTMLElement | null>(null);

  const [adminPanelOpen, setAdminPanelOpen] = useState(false);
  /** Project the settings open at (rail group menu "Project settings…") */
  const [adminProjectId, setAdminProjectId] = useState<string | null>(null);
  useEffect(() => {
    const open = (event: Event & { detail?: { projectId?: string } }) => {
      setAdminProjectId(event.detail?.projectId ?? null);
      setAdminPanelOpen(true);
    };
    window.addEventListener(PROJECT_SETTINGS_EVENT, open);
    return () => window.removeEventListener(PROJECT_SETTINGS_EVENT, open);
  }, []);

  const navigateRef = useRef(navigate);
  useEffect(() => {
    navigateRef.current = navigate;
  }, [navigate]);

  // Links open in the configured browser (#140): app anchors, and Electron's window.open (Web-IDE)
  const linkTarget = settings?.linkTarget;
  useEffect(() => {
    if (linkTarget) setLinkTarget(linkTarget);
  }, [linkTarget]);
  const linkKeys = settings?.linkKeys;
  useEffect(() => setLinkKeys(linkKeys), [linkKeys]);
  useEffect(() => {
    const offAnchors = installAnchorInterception();
    const offOpenLink = window.electronAPI?.onOpenLink?.((url, gesture) =>
      openLink(url, undefined, gesture ? getLinkKeys().cmd : undefined)
    );
    return () => {
      offAnchors();
      offOpenLink?.();
    };
  }, []);
  useLinkBrowserTabs();

  // Menu "Settings…" (Cmd+,); only opens, so the renderer's own Cmd+, firing too is harmless
  useEffect(() => window.electronAPI?.onOpenSettings?.(() => setAdminPanelOpen(true)), []);

  const handleSelectDashboard = () => navigate('/dashboard');
  // Back from the usage details: previous view inside the app, else the dashboard
  const handleBackFromUsage = () =>
    location.key !== 'default' ? navigate(-1) : handleSelectDashboard();
  // Stable: AgentsView's attach callbacks depend on it
  const openAgentsView = useCallback(() => navigate('/agents'), [navigate]);
  // The agents view's part of the app shell: activity bar, module UIs after New task, rail modes
  const agentsHost = useHost();
  const agentsTransport = useTransport();
  const paneModes = usePaneModes(modes);
  const hostViews = useHostViews(modes, apps);
  const viewHost = useMemo<AgentsHost>(
    () => ({
      ...agentsHost,
      renderActivityBar: ({ onToggleRail }) => (
        <ModeSwitcher modes={modes} onToggleRail={onToggleRail} />
      ),
      headerSlot: <AgentsRailSlot ids={railSlots} />,
      ...paneModeHost(paneModes),
      ...hostViews,
    }),
    [agentsHost, modes, railSlots, paneModes, hostViews]
  );
  const railModes = useMemo(() => modes.map((m) => ({ ...m, icon: moduleIcon(m.icon) })), [modes]);
  // `/agents?attach=<jobId>` (e.g. from the board): the view opens it once the session list has it
  const [attachId, setAttachId] = useState<string | null>(null);
  const attachParam =
    activeTab === 'agents' ? new URLSearchParams(location.search).get('attach') : null;
  useEffect(() => {
    if (!attachParam) return;
    setAttachId(attachParam);
    navigate('/agents', { replace: true });
  }, [attachParam, navigate]);
  // Taken over: the same link may open it again later
  const clearAttach = useCallback(() => setAttachId(null), []);
  // A mode with `rail` lists its items in the rail column; agent tabs it opens show beside them
  const railModeActive = modes.some((m) => m.rail && m.id === activeTab);
  const [modeWorkspace, setModeWorkspace] = useState(false);
  const openAgentInMode = useCallback((jobId: string, target = '') => {
    if (!jobId || !isAgentTarget(target)) return;
    setAgentTarget(target);
    setAttachId(jobId);
    setModeWorkspace(true);
  }, []);
  const modeShell = useMemo<ModeShell>(
    () => ({
      workspace: modeWorkspace,
      showWorkspace: setModeWorkspace,
      openAgent: openAgentInMode,
    }),
    [modeWorkspace, openAgentInMode]
  );
  // Board "Agent starten" and "New chat" (#19): composer prefill
  // via router state, which external links cannot set
  const prefill = activeTab === 'agents' ? (location.state as AgentsPrefill | null) : null;
  const consumePrefill = useCallback(
    () => navigate('/agents', { replace: true, state: null }),
    [navigate]
  );
  const [pullsQuery, setPullsQuery] = useSearchParams();

  // A project opens in Code mode
  const handleSelectApp = (id: string) => {
    const app = apps.find((a) => a.id === id);
    if (app) navigate(codeUrl(app.path));
  };

  // Keyboard shortcuts; the agents workspace (also shown beside a `rail` mode) splits its pane
  const splitView =
    activeTab === 'agents' || (railModeActive && modeWorkspace) ? undefined : activeTab;
  const keyboardShortcutActions = useMemo(
    () => [
      { id: 'goToDashboard' as keyof KeyboardShortcuts, handler: handleSelectDashboard },
      { id: 'goToDashboardAlt' as keyof KeyboardShortcuts, handler: handleSelectDashboard },
      { id: 'openSettings' as keyof KeyboardShortcuts, handler: () => setAdminPanelOpen(true) },
      { id: 'openSettingsAlt' as keyof KeyboardShortcuts, handler: () => setAdminPanelOpen(true) },
      { id: 'openAgents' as keyof KeyboardShortcuts, handler: () => navigate('/agents') },
      // On a mode route the split opens that view beside an empty pane in a new agents tab
      {
        id: 'splitRight' as keyof KeyboardShortcuts,
        handler: () => runWorkspaceCommand({ type: 'split', zone: 'right', view: splitView }),
      },
      {
        id: 'splitDown' as keyof KeyboardShortcuts,
        handler: () => runWorkspaceCommand({ type: 'split', zone: 'bottom', view: splitView }),
      },
      {
        id: 'newBrowserTab' as keyof KeyboardShortcuts,
        handler: () => runWorkspaceCommand({ type: 'browser-tab' }),
      },
      // Also typed inside the native browser page (forwarded chord) or its address bar
      {
        id: 'closeTab' as keyof KeyboardShortcuts,
        // An open dialog (palette, settings) owns the keyboard: the tab behind it stays
        handler: () => {
          if (!document.querySelector('[role="dialog"][aria-modal="true"]'))
            runWorkspaceCommand({ type: 'close-tab' });
        },
      },
      // Opens the BTW tab of the focused Claude pane; other panes ignore it
      {
        id: 'openBtw' as keyof KeyboardShortcuts,
        handler: () => runWorkspaceCommand({ type: 'btw' }),
      },
    ],
    [navigate, splitView]
  );

  useKeyboardShortcuts({
    shortcuts: settings?.keyboardShortcuts,
    actions: keyboardShortcutActions,
    enabled: !adminPanelOpen, // Disable when admin panel is open
  });

  // Command palette (Cmd/Ctrl+P). Agent-specific commands are registered by AgentsView.
  const command = (
    id: string,
    title: string,
    group: string,
    run: () => void,
    keywords?: string
  ): PaletteCommand => ({ id: `app.${id}`, title, group, scope: 'command', keywords, run });
  const paletteCommands: PaletteCommand[] = [
    command('dashboard', 'Go to dashboard', 'Navigate', handleSelectDashboard, 'home overview'),
    command(
      'usage',
      'Open usage',
      'Navigate',
      () => navigate('/usage'),
      'tokens limits codex claude'
    ),
    command('agents', 'Open agents view', 'Navigate', () => navigate('/agents'), 'claude sessions'),
    command(
      'board',
      'Open board',
      'Navigate',
      () => navigate('/board'),
      'issues kanban github project'
    ),
    command(
      'issues',
      'Open issues',
      'Navigate',
      () => navigate('/issues'),
      'github issues list repos'
    ),
    command('code', 'Open code mode', 'Navigate', () => navigate('/code'), 'ide vscode editor'),
    ...modeCommands(modes, navigate),
    ...(cockpitAvailable
      ? [command('app.cockpit.panel', 'Toggle Cockpit panel', 'View', toggleCockpit)]
      : []),
    command(
      'btw',
      'Open BTW answers',
      'Agents',
      () => runWorkspaceCommand({ type: 'btw' }),
      'by the way side question /btw'
    ),
    command('settings', 'Open settings', 'Navigate', () => setAdminPanelOpen(true), 'admin'),
    command('modules.reload', 'Reload modules', 'Modules', reloadModulesWithToast, 'plugins pro'),
    // Disabled projects never reach the client (GET /api/apps leaves them out)
    ...apps.map(
      (a): PaletteCommand => ({
        id: `project.${a.id}`,
        title: a.name,
        group: 'Project',
        scope: 'project',
        run: () => handleSelectApp(a.id),
      })
    ),
  ];
  useRegisterCommands('app', paletteCommands);
  const palette = useCommandPalette();

  if (loading || !modulesReady) {
    // The bar stays reachable even when a connected instance never answers
    return (
      <div className="flex flex-col min-h-screen">
        <BackendBar />
        <LoadingSkeleton />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-900 text-gray-100 font-sans flex overflow-hidden">
      {/* Toast notifications: click-through, never block controls (#183) */}
      <PassThroughToaster
        position="top-right"
        toastOptions={{
          duration: 4000,
          style: {
            background: '#344a7b',
            color: '#f3f4f6',
            border: '1px solid #374151',
          },
          success: {
            iconTheme: { primary: '#10b981', secondary: '#f3f4f6' },
          },
          error: {
            iconTheme: { primary: '#ef4444', secondary: '#f3f4f6' },
          },
        }}
      />

      {/* Unknown path, e.g. a module mode whose module is not loaded (#165): overview */}
      {!knownRoute && <Navigate to={segment ? '/dashboard' : '/agents'} replace />}

      {/* TitleBar - custom titlebar with tabs and pane controls */}
      <TitleBar
        onOpenDashboard={handleSelectDashboard}
        onOpenPalette={palette.open}
        onTabsOutlet={setTabsOutlet}
        cockpit={cockpitAvailable ? { open: cockpitOpen, toggle: toggleCockpit } : undefined}
      />

      {/* One shell: the agents rail on every route; the other views fill its main area */}
      <main className="flex-1 flex flex-col relative overflow-hidden mt-10">
        {/* Connected to another instance (docs/MODULES.md, "Backend target"): every mode */}
        <BackendBar />
        {/* Small screens: the agents page is the rail, so other views need a way back to it */}
        {activeTab !== 'agents' && (
          <header className="flex md:hidden items-center gap-2 px-3 py-2 border-b border-gray-800 bg-gray-900">
            <button
              onClick={() => navigate('/agents')}
              className="flex items-center gap-2 px-2 py-1 rounded text-sm text-gray-300 hover:text-white hover:bg-gray-800"
            >
              <Bot size={16} /> Agents
            </button>
            {activeTab !== 'dashboard' && (
              <button
                onClick={handleSelectDashboard}
                className="flex items-center gap-2 px-2 py-1 rounded text-sm text-gray-300 hover:text-white hover:bg-gray-800"
              >
                <Rocket size={16} /> Dashboard
              </button>
            )}
          </header>
        )}

        <div className="flex-1 min-h-0 relative flex">
          <div
            className="flex-1 min-w-0 relative"
            style={{ marginRight: 'var(--cockpit-inset, 0px)' }}
          >
            {/* Always mounted so attached terminals survive navigation */}
            <div className="absolute inset-0 flex flex-col min-h-0">
              <ViewBoundary name="Agents">
                <AgentsProvider transport={agentsTransport} host={viewHost}>
                  <AgentsView
                    tabsOutlet={tabsOutlet}
                    active={activeTab === 'agents' || (railModeActive && modeWorkspace)}
                    apps={apps}
                    onExit={handleSelectDashboard}
                    onOpenView={openAgentsView}
                    // `rail` modes list their items in the rail column
                    railOutlet={railModeActive}
                    nav={{
                      onOpenDashboard: handleSelectDashboard,
                      modes: railModes,
                      onOpenSettings: () => setAdminPanelOpen(true),
                      onOpenProject: handleSelectApp,
                    }}
                    selectedId={attachId}
                    onSelectedIdChange={clearAttach}
                    prefill={prefill}
                    onPrefillConsumed={consumePrefill}
                  >
                    {/* Dashboard behind the rocket */}
                    <div
                      className={
                        activeTab === 'dashboard' ? 'absolute inset-0 overflow-auto' : 'hidden'
                      }
                    >
                      <ViewBoundary name="Dashboard">
                        <DashboardView active={activeTab === 'dashboard'} apps={apps} />
                      </ViewBoundary>
                    </div>

                    {/* Usage per provider - polls only while active */}
                    <div
                      className={
                        activeTab === 'usage' ? 'absolute inset-0 z-10 overflow-auto' : 'hidden'
                      }
                      aria-hidden={activeTab !== 'usage'}
                    >
                      <ViewBoundary name="Usage">
                        <UsageView active={activeTab === 'usage'} onBack={handleBackFromUsage} />
                      </ViewBoundary>
                    </div>

                    {/* Agent map: coordinator → domains → workers → sub-agents, polls only while active */}
                    <div
                      className={
                        activeTab === 'map'
                          ? 'absolute inset-0 z-10 flex flex-col min-h-0'
                          : 'hidden'
                      }
                      aria-hidden={activeTab !== 'map'}
                    >
                      <ViewBoundary name="Agent map">
                        <AgentMapView active={activeTab === 'map'} />
                      </ViewBoundary>
                    </div>

                    {/* Agent task board - kept mounted like the agents view, polls only while active */}
                    <div
                      className={
                        activeTab === 'board'
                          ? 'absolute inset-0 z-10 flex flex-col min-h-0'
                          : 'hidden'
                      }
                      aria-hidden={activeTab !== 'board'}
                    >
                      <ViewBoundary name="Board">
                        <BoardView active={activeTab === 'board'} />
                      </ViewBoundary>
                    </div>

                    {/* Code mode - kept mounted so the Web-IDE iframe survives navigation */}
                    <div
                      className={
                        activeTab === 'code'
                          ? 'absolute inset-0 z-10 flex flex-col min-h-0'
                          : 'hidden'
                      }
                      aria-hidden={activeTab !== 'code'}
                    >
                      <ViewBoundary name="Code">
                        <CodeView active={activeTab === 'code'} apps={apps} />
                      </ViewBoundary>
                    </div>

                    {/* Module modes - kept mounted, told whether they are visible */}
                    {modes.map((m) => (
                      <div
                        key={m.id}
                        className={
                          activeTab === m.id
                            ? 'absolute inset-0 z-10 flex flex-col min-h-0'
                            : 'hidden'
                        }
                        aria-hidden={activeTab !== m.id}
                      >
                        <ViewBoundary name={m.label}>
                          <ModuleMode
                            id={m.id}
                            active={activeTab === m.id}
                            shell={m.rail ? modeShell : undefined}
                          />
                        </ViewBoundary>
                      </div>
                    ))}

                    {/* Issues of the projects' repos, also off the board - kept mounted, polls only while active */}
                    <div
                      className={
                        activeTab === 'issues'
                          ? 'absolute inset-0 z-10 flex flex-col min-h-0'
                          : 'hidden'
                      }
                      aria-hidden={activeTab !== 'issues'}
                    >
                      <ViewBoundary name="Issues">
                        <ConnectedIssuesPage active={activeTab === 'issues'} />
                      </ViewBoundary>
                    </div>

                    {/* Open pull requests (#157); the PR data comes from AgentsView via context */}
                    {activeTab === 'pulls' && (
                      <div className="absolute inset-0 z-10 flex flex-col min-h-0">
                        <ViewBoundary name="Pull requests">
                          <ConnectedPullRequestsPage
                            searchParams={pullsQuery}
                            setSearchParams={setPullsQuery}
                          />
                        </ViewBoundary>
                      </div>
                    )}
                  </AgentsView>
                  <ViewBoundary name="Instruct" silent>
                    <InstructDialog />
                  </ViewBoundary>
                </AgentsProvider>
              </ViewBoundary>
            </div>
          </div>
          {cockpitAvailable && (
            <ViewBoundary name="Cockpit">
              <CockpitPanel open={cockpitOpen} onClose={toggleCockpit} />
            </ViewBoundary>
          )}
        </div>
      </main>

      {/* Admin Panel Modal */}
      <ViewBoundary name="Settings">
        <AdminPanel
          isOpen={adminPanelOpen}
          focusProjectId={adminProjectId}
          onClose={() => {
            setAdminPanelOpen(false);
            setAdminProjectId(null);
          }}
          onConfigChange={refreshApps}
        />
      </ViewBoundary>

      {/* Desktop app: update progress and "Restart to update" (electron/updater.js) */}
      <ViewBoundary name="Update" silent>
        <UpdateBanner />
      </ViewBoundary>

      <ViewBoundary name="Modules" silent>
        <ModuleSlot modules={modules} />
      </ViewBoundary>
    </div>
  );
}

function AppRouter() {
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/agents" replace />} />
      {/* AppContent resolves the path: host modes, module modes, else /agents */}
      <Route path="*" element={<AppContent />} />
    </Routes>
  );
}

export default function App() {
  // HashRouter for Electron (file://) and the iOS app (capacitor://): no server-side routing there
  const Router = isElectron || isNativeApp ? HashRouter : BrowserRouter;

  return (
    <ErrorBoundary>
      <Router>
        <CommandPaletteProvider>
          <GlobalSearchProvider>
            <OrkumoAgentsProvider>
              <AppRouter />
            </OrkumoAgentsProvider>
          </GlobalSearchProvider>
        </CommandPaletteProvider>
      </Router>
    </ErrorBoundary>
  );
}
