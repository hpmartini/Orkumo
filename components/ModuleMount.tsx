import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { RailOutletContext } from '@hpmartini/agents-ui/components/AgentsView/railOutlet';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { API_BASE_URL } from '../utils/apiConfig';
import { boardUrl, codeUrl } from '../utils/codeTarget';
import { isAgentTarget, setAgentTarget, useAgentTarget } from '../utils/agentTarget';
import { openInstruct, type InstructTarget } from './InstructDialog';
import {
  connectBackend,
  disconnectBackend,
  getBackend,
  type Backend,
} from '../utils/backendTarget';
import { loadModuleStyles } from '../utils/moduleStyles';
import { isModuleLoaded, useModulesGeneration } from '../hooks/useModules';

/** What the shell hands a module UI on mount and on every update (docs/MODULES.md, "Frontend") */
export interface ModuleHost {
  active: boolean;
  search: string;
  navigate: (to: string) => void;
  setSearch: (params: Record<string, string>) => void;
  apiBase: string;
  toast: { success: (msg: string) => void; error: (msg: string) => void };
  urls: {
    code: (path: string) => string;
    board: (repo: string, agentId?: string) => string;
    agent: (jobId: string) => string;
  };
  /** Instance the AgentsView talks to: '' (this machine) or a module API prefix (#220) */
  agentTarget: string;
  /** Switches it; only '' or `/modules/<id>/...` is accepted. Open tabs keep their instance. */
  setAgentTarget: (target: string) => void;
  /** Instance the whole UI talks to (docs/MODULES.md, "Backend target"); null is this machine */
  backend: Backend | null;
  /** Connects the whole UI to `/api<prefix>` and reloads; only `/modules/<id>/...` is accepted */
  connectBackend: (prefix: string, label: string) => void;
  /** Back to this machine; reloads */
  disconnectBackend: () => void;
  /**
   * Set when the UI is shown inside an orchestrator's agent pane (`Show in <label>`); `task` in
   * the maximised threads panel: one report task's details
   */
  pane?: { orchestrator: string; task?: { project: string; task: string } };
  /** Opens the Instruct dialog: one message about this item to its orchestrator (module UI, e.g. Cockpit) */
  instruct: (target: InstructTarget) => void;
  /**
   * Opens agent `jobId` of instance `target` ('' or a module prefix, like `setAgentTarget`) in a
   * tab once it is listed: beside the rail in a `rail` mode, else in Agents
   */
  openAgent: (jobId: string, target?: string) => void;
  /** Mode with `rail`: the rail column to render the mode's own items into while visible, else null */
  rail: HTMLElement | null;
  /** Mode with `rail`: the agents workspace (tabs) shows in place of the mode's main area */
  workspace: boolean;
  /** Mode with `rail`: workspace (true) or the mode's main area (false); does nothing elsewhere */
  showWorkspace: (visible: boolean) => void;
}

/** What the shell gives a mode with `rail` (docs/MODULES.md, "Modes") */
export interface ModeShell {
  workspace: boolean;
  showWorkspace: (visible: boolean) => void;
  openAgent: (jobId: string, target?: string) => void;
}

interface MountHandle {
  update?: (host: ModuleHost) => void;
  unmount?: () => void;
}

type MountStatus = { phase: 'loading' } | { phase: 'ready' } | { phase: 'failed'; reason: string };
/** How long a module view may be empty after an error before it counts as stopped */
const EMPTY_MS = 300;
const LOADING: MountStatus = { phase: 'loading' };

const urls: ModuleHost['urls'] = {
  code: codeUrl,
  board: boardUrl,
  agent: (jobId) => `/agents?attach=${encodeURIComponent(jobId)}`,
};
const hostToast: ModuleHost['toast'] = {
  success: (msg) => void toast.success(msg),
  error: (msg) => void toast.error(msg),
};

/**
 * Host object for a module UI; a new one whenever `active`, the query string, the agent target or
 * the mode shell (`rail` modes) changes
 */
export function useModuleHost(
  active: boolean,
  shell?: ModeShell,
  rail: HTMLElement | null = null,
  ownSearch = false
): ModuleHost {
  const navigate = useNavigate();
  const { search: routeSearch } = useLocation();
  const [, setSearchParams] = useSearchParams();
  // In a split pane the module lives on /agents: its query state stays in the pane
  const [paneSearch, setPaneSearch] = useState('');
  const search = ownSearch ? paneSearch : routeSearch;
  const agentTarget = useAgentTarget();
  // Both change identity on every route change; refs keep updates to active/search changes
  const router = useRef({ navigate, setSearchParams });
  useEffect(() => {
    router.current = { navigate, setSearchParams };
  }, [navigate, setSearchParams]);
  return useMemo(
    () => ({
      active,
      search,
      navigate: (to) => router.current.navigate(to),
      setSearch: (params) => {
        if (!ownSearch) return router.current.setSearchParams(params);
        const query = new URLSearchParams(params).toString();
        setPaneSearch(query ? `?${query}` : '');
      },
      apiBase: API_BASE_URL,
      toast: hostToast,
      urls,
      agentTarget,
      setAgentTarget,
      backend: getBackend(),
      connectBackend,
      disconnectBackend,
      instruct: openInstruct,
      openAgent:
        shell?.openAgent ??
        ((jobId, target = '') => {
          if (!jobId || !isAgentTarget(target)) return;
          setAgentTarget(target);
          router.current.navigate(urls.agent(jobId));
        }),
      rail,
      workspace: shell?.workspace ?? false,
      showWorkspace: shell?.showWorkspace ?? (() => {}),
    }),
    [active, search, agentTarget, shell, rail, ownSearch]
  );
}

/**
 * Hands a module's UI its own empty div: ui.js exports mount(el, host) -> cleanup | { update, unmount }.
 * Not a React component, since a bundled module brings its own React copy (docs/MODULES.md).
 */
export function ModuleMount({
  id,
  host,
  className,
  showStatus = false,
}: {
  id: string;
  host: ModuleHost;
  className?: string;
  /** Show loading and failure in place of the module; for a whole view, not for small slots */
  showStatus?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const handle = useRef<MountHandle | null>(null);
  // mount() gets the host current when the import resolves, not the one of the first render
  const hostRef = useRef(host);
  // After a module reload: unmount, then import the new ui.js (new URL, the browser caches per URL)
  const gen = useModulesGeneration();
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<MountStatus>(LOADING);

  useEffect(() => {
    hostRef.current = host;
    handle.current?.update?.(host);
  }, [host]);

  useEffect(() => {
    let cancelled = false;
    // The list refetch removes this mount right after; importing now would only 404
    if (!isModuleLoaded(id)) return;
    setStatus(LOADING);
    const src = `${API_BASE_URL}/modules/${id}/ui.js`;
    const query = new URLSearchParams({
      ...(gen && { v: String(gen) }),
      ...(attempt && { retry: String(attempt) }),
    }).toString();
    Promise.all([import(/* @vite-ignore */ query ? `${src}?${query}` : src), loadModuleStyles(gen)])
      .then(([mod]) => {
        if (cancelled || !ref.current) return;
        const result = mod.mount(ref.current, hostRef.current);
        handle.current = typeof result === 'function' ? { unmount: result } : (result ?? null);
        setStatus({ phase: 'ready' });
      })
      .catch((error) => {
        console.error(`[Modules] UI of "${id}" failed to load:`, error);
        if (cancelled) return;
        setStatus({
          phase: 'failed',
          reason: error instanceof Error ? error.message : String(error),
        });
      });
    return () => {
      cancelled = true;
      handle.current?.unmount?.();
      handle.current = null;
    };
  }, [id, gen, attempt]);

  // A module brings its own React: an error while it renders empties its div and is reported to the
  // window, no boundary of ours sees it. A view that stays empty after such an error stopped.
  const ready = status.phase === 'ready';
  useEffect(() => {
    const el = ref.current;
    if (!showStatus || !ready || !el) return;
    let reason = '';
    let timer = 0;
    const check = () => {
      window.clearTimeout(timer);
      if (!reason || el.childNodes.length > 0) return;
      timer = window.setTimeout(() => setStatus({ phase: 'failed', reason }), EMPTY_MS);
    };
    const onError = (event: Event & { message?: string; error?: unknown }) => {
      reason = event.message || String(event.error);
      check();
    };
    const observer = new MutationObserver(check);
    observer.observe(el, { childList: true });
    window.addEventListener('error', onError);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      window.removeEventListener('error', onError);
    };
  }, [showStatus, ready]);

  const covered = showStatus && !ready;
  return (
    <>
      {covered && (
        <div
          className={`flex flex-col items-center justify-center gap-3 p-6 text-sm text-gray-400 ${className ?? ''}`}
        >
          {status.phase === 'failed' ? (
            <>
              <div role="alert" className="max-w-prose text-center">
                <p className="text-red-300">This view could not be shown.</p>
                <p className="mt-1 break-words">{status.reason}</p>
              </div>
              <button
                type="button"
                onClick={() => setAttempt((n) => n + 1)}
                className="rounded border border-gray-600 px-3 py-1 text-gray-200 hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-400"
              >
                Load again
              </button>
            </>
          ) : (
            <p role="status">Loading…</p>
          )}
        </div>
      )}
      <div ref={ref} data-module={id} className={className} hidden={covered} />
    </>
  );
}

/**
 * A module's work mode at /<id>: kept mounted, told via `active` whether it is visible. A `rail`
 * mode gets `shell` and, while visible, the rail column (every route below AgentsView sees it).
 */
export function ModuleMode({
  id,
  active,
  shell,
  inPane = false,
}: {
  id: string;
  active: boolean;
  shell?: ModeShell;
  /** Shown in a split pane: own query state, never the rail column */
  inPane?: boolean;
}) {
  const outlet = useContext(RailOutletContext);
  const host = useModuleHost(active, shell, shell && active ? outlet : null, inPane);
  return <ModuleMount id={id} host={host} className="flex-1 min-h-0" showStatus />;
}
