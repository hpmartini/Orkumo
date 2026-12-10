import { useState, useEffect, useRef, useMemo } from 'react';
import {
  ExternalLink,
  Terminal as TerminalIcon,
  Globe,
  Trash2,
  ChevronDown,
  ChevronUp,
  Search,
} from 'lucide-react';
import type { ConsoleLog, NetworkLog } from '../../types';
import { ConsoleLogEntry } from './ConsoleLogEntry';
import { NetworkLogEntry } from './NetworkLogEntry';
import { DevToolsErrorBoundary } from './DevToolsErrorBoundary';
import { ElectronBrowserView } from './ElectronBrowserView';
import {
  BrowserToolbar,
  normalizeAddress,
  type BrowserChromeProps,
  type Viewport,
} from './BrowserToolbar';

interface BrowserPreviewPanelProps extends BrowserChromeProps {
  url: string;
  appId: string;
  /** Workspace pane id: keeps the native view (page, history) over a remount */
  viewKey?: string;
  /** Controlled devtools visibility */
  showDevTools?: boolean;
  /** Callback when devtools visibility changes */
  onShowDevToolsChange?: (show: boolean) => void;
  /** Controlled devtools active tab */
  activeTab?: 'console' | 'network';
  /** Callback when devtools tab changes */
  onActiveTabChange?: (tab: 'console' | 'network') => void;
  /** Controlled console filter */
  filter?: 'all' | 'log' | 'warn' | 'error';
  /** Callback when console filter changes */
  onFilterChange?: (filter: 'all' | 'log' | 'warn' | 'error') => void;
}

const VIEWPORT_WIDTHS: Record<Viewport, string> = {
  desktop: '100%',
  tablet: '768px',
  mobile: '375px',
};

const MAX_LOGS = 500;

export const BrowserPreviewPanel = ({
  url,
  appId,
  viewKey,
  showDevTools: controlledShowDevTools,
  onShowDevToolsChange,
  activeTab: controlledActiveTab,
  onActiveTabChange,
  filter: controlledFilter,
  onFilterChange,
  ...chrome
}: BrowserPreviewPanelProps) => {
  // Check if we're running in Electron with BrowserView support
  const isElectron = typeof window !== 'undefined' && window.electronAPI?.browserView !== undefined;

  // A browser tab opened empty ("+", shortcut): address field first, the view once it has one
  if (!url && chrome.onNavigated) {
    return <EmptyBrowserTab {...chrome} />;
  }

  // If running in Electron, use the native BrowserView component
  if (isElectron) {
    return <ElectronBrowserView url={url} appId={appId} viewKey={viewKey} {...chrome} />;
  }

  // Otherwise, fall back to iframe-based preview (web mode)
  return (
    <IframeBrowserPreview
      url={url}
      appId={appId}
      showDevTools={controlledShowDevTools}
      onShowDevToolsChange={onShowDevToolsChange}
      activeTab={controlledActiveTab}
      onActiveTabChange={onActiveTabChange}
      filter={controlledFilter}
      onFilterChange={onFilterChange}
      {...chrome}
    />
  );
};

/** Browser tab without an address yet: the bar with the focused address field, a calm body */
function EmptyBrowserTab({ onNavigated, autoFocusAddress = true, ...chrome }: BrowserChromeProps) {
  const [address, setAddress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    const next = normalizeAddress(address);
    if (next) onNavigated?.(next);
    else setError(address.trim() ? 'Only http and https addresses can be opened' : null);
  };
  return (
    <div className="h-full flex flex-col bg-gray-900" data-empty-browser>
      <BrowserToolbar
        {...chrome}
        bare
        autoFocus={autoFocusAddress}
        url={address}
        onUrlChange={(next) => {
          setAddress(next);
          setError(null);
        }}
        onSubmit={submit}
        urlError={error}
        viewport="desktop"
        onViewportChange={() => {}}
        devToolsOpen={false}
        onToggleDevTools={() => {}}
      />
      <div className="flex-1 flex flex-col items-center justify-center gap-2 text-center px-6">
        <Globe size={20} className="text-gray-600" aria-hidden />
        <p className="text-sm text-gray-400">Web pages and local dev servers</p>
        <p className="text-xs text-gray-500">
          e.g. <span className="font-mono">localhost:5173</span> or{' '}
          <span className="font-mono">github.com</span>
        </p>
      </div>
    </div>
  );
}

// Iframe-based browser preview for non-Electron environments
const IframeBrowserPreview = ({
  url,
  onNavigated,
  autoFocusAddress: _autoFocusAddress,
  onActivate: _onActivate,
  showDevTools: controlledShowDevTools,
  onShowDevToolsChange,
  activeTab: controlledActiveTab,
  onActiveTabChange,
  filter: controlledFilter,
  onFilterChange,
  ...chrome
}: BrowserPreviewPanelProps) => {
  const [viewport, setViewport] = useState<Viewport>('desktop');
  const [iframeKey, setIframeKey] = useState(0);
  const [currentUrl, setCurrentUrl] = useState(url);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [consoleLogs, setConsoleLogs] = useState<ConsoleLog[]>([]);
  const [networkLogs, setNetworkLogs] = useState<NetworkLog[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const iframeRef = useRef<HTMLIFrameElement>(null);

  // Use controlled or uncontrolled state for devtools visibility
  const [internalShowDevTools, setInternalShowDevTools] = useState(true);
  const showDevTools = controlledShowDevTools ?? internalShowDevTools;
  const setShowDevTools = (show: boolean) => {
    if (onShowDevToolsChange) {
      onShowDevToolsChange(show);
    } else {
      setInternalShowDevTools(show);
    }
  };

  // Use controlled or uncontrolled state for active tab
  const [internalActiveTab, setInternalActiveTab] = useState<'console' | 'network'>('console');
  const activeTab = controlledActiveTab ?? internalActiveTab;
  const setActiveTab = (tab: 'console' | 'network') => {
    if (onActiveTabChange) {
      onActiveTabChange(tab);
    } else {
      setInternalActiveTab(tab);
    }
  };

  // Use controlled or uncontrolled state for filter
  const [internalFilter, setInternalFilter] = useState<'all' | 'log' | 'warn' | 'error'>('all');
  const filter = controlledFilter ?? internalFilter;
  const setFilter = (f: 'all' | 'log' | 'warn' | 'error') => {
    if (onFilterChange) {
      onFilterChange(f);
    } else {
      setInternalFilter(f);
    }
  };

  // For console/network capture, apps need to include the logger script themselves
  // or we can try to inject it via the proxy (limited support for Vite/HMR apps)

  // Sync currentUrl with url prop when it changes (e.g., app restarts on different port)
  useEffect(() => {
    setCurrentUrl(url);
    setUrlError(null); // Clear error when URL prop updates
    setConsoleLogs([]); // Clear old logs
    setNetworkLogs([]);
  }, [url]);

  // Listen for console and network messages from iframe
  useEffect(() => {
    const handler = (event: MessageEvent) => {
      // Validate origin - accept from:
      // 1. Same origin (proxy serves content from our server)
      // 2. localhost/127.0.0.1 (direct localhost access fallback)
      const isSameOrigin = event.origin === window.location.origin;
      const allowedOrigins = [
        'http://localhost',
        'http://127.0.0.1',
        'https://localhost',
        'https://127.0.0.1',
      ];
      const isAllowedOrigin = allowedOrigins.some((origin) => event.origin.startsWith(origin));

      if (!isSameOrigin && !isAllowedOrigin) {
        return;
      }

      // Handle console messages
      if (event.data?.type === 'devorbit-console') {
        const log: ConsoleLog = {
          id: crypto.randomUUID(),
          method: event.data.method,
          args: event.data.args,
          timestamp: event.data.timestamp,
          url: event.data.url,
          uncaught: event.data.uncaught,
        };

        setConsoleLogs((prev) => {
          const newLogs = prev.length >= MAX_LOGS ? [...prev.slice(1), log] : [...prev, log];
          return newLogs;
        });
      }
      // Handle network messages
      else if (event.data?.type === 'devorbit-network') {
        const log: NetworkLog = {
          id: crypto.randomUUID(),
          method: event.data.method,
          url: event.data.url,
          status: event.data.status,
          error: event.data.error,
          duration: event.data.duration,
          timestamp: event.data.timestamp,
        };

        setNetworkLogs((prev) => {
          const newLogs = prev.length >= MAX_LOGS ? [...prev.slice(1), log] : [...prev, log];
          return newLogs;
        });
      }
    };

    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, []);

  // Handle iframe load - script is injected by the proxy endpoint
  const handleIframeLoad = () => {
    // The /api/preview/:port/* proxy automatically injects iframe-logger.js
    // into the HTML response, so no manual injection needed
    console.log('[BrowserPreview] Iframe loaded, logger script should be active');
  };

  const clearLogs = () => {
    setConsoleLogs([]);
    setNetworkLogs([]);
  };

  // Memoize filtered console logs
  const filteredConsoleLogs = useMemo(
    () =>
      consoleLogs.filter(
        (log) =>
          (filter === 'all' || log.method === filter) &&
          (searchTerm === '' ||
            log.args.some((arg) => String(arg).toLowerCase().includes(searchTerm.toLowerCase())))
      ),
    [consoleLogs, filter, searchTerm]
  );

  const handleRefresh = () => {
    // Only http(s): never javascript: or data: URIs; a missing scheme is added
    const next = normalizeAddress(currentUrl);
    if (!next) {
      setUrlError('Only http and https addresses can be opened');
      return;
    }
    setUrlError(null);
    setCurrentUrl(next);
    setIframeKey((prev) => prev + 1);
    onNavigated?.(next);
  };

  if (!url) {
    return (
      <div className="h-full flex flex-col bg-gray-900">
        <div className="px-3 py-2 bg-gray-850 border-b border-gray-700 font-semibold text-sm">
          Browser Preview
        </div>
        <div className="flex-1 flex items-center justify-center text-gray-500">
          <div className="text-center">
            <ExternalLink className="w-12 h-12 mx-auto opacity-50 mb-3" />
            <div>Application not running</div>
            <div className="text-sm mt-2">Start the app to see preview</div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col bg-gray-900">
      <BrowserToolbar
        {...chrome}
        url={currentUrl}
        onUrlChange={(next) => {
          setCurrentUrl(next);
          setUrlError(null); // Clear error on input change
        }}
        onSubmit={handleRefresh}
        urlError={urlError}
        viewport={viewport}
        onViewportChange={setViewport}
        devToolsOpen={showDevTools}
        onToggleDevTools={() => setShowDevTools(!showDevTools)}
      />

      {/* Split: iframe + devtools */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* iframe Container */}
        <div className="flex-1 overflow-auto bg-white p-4">
          <div className="w-full h-full" style={{ width: VIEWPORT_WIDTHS[viewport] }}>
            <iframe
              ref={iframeRef}
              key={iframeKey}
              src={currentUrl}
              onLoad={handleIframeLoad}
              className="w-full h-full bg-white shadow-lg"
              style={{ border: '1px solid #e5e7eb' }}
              // Security note: allow-same-origin + allow-scripts is required for local dev servers
              // that use postMessage and hot reload. This combination allows iframe to access parent,
              // but is acceptable because:
              // 1. This dashboard is for LOCAL DEVELOPMENT ONLY (not production)
              // 2. All previewed apps are trusted code running on localhost
              // 3. This enables essential features like HMR (Hot Module Replacement)
              // The proxy endpoint (/api/preview/:port/*) injects the logger script automatically
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
              title="App Preview"
            />
          </div>
        </div>

        {/* DevTools Panel */}
        {showDevTools && (
          <div className="h-64 border-t border-gray-700 flex flex-col bg-gray-950">
            {/* DevTools Header */}
            <div className="flex items-center justify-between px-3 py-1.5 bg-gray-900 border-b border-gray-700">
              <div className="flex items-center gap-4">
                <div className="flex gap-2" role="tablist">
                  <button
                    role="tab"
                    aria-selected={activeTab === 'console'}
                    aria-controls="console-panel"
                    onClick={() => setActiveTab('console')}
                    className={`flex items-center gap-1 px-3 py-1 rounded text-sm transition-colors ${
                      activeTab === 'console'
                        ? 'bg-blue-600 text-white'
                        : 'text-gray-400 hover:text-white hover:bg-gray-800'
                    }`}
                  >
                    <TerminalIcon className="w-3 h-3" />
                    Console ({consoleLogs.length})
                  </button>
                  <button
                    role="tab"
                    aria-selected={activeTab === 'network'}
                    aria-controls="network-panel"
                    onClick={() => setActiveTab('network')}
                    className={`flex items-center gap-1 px-3 py-1 rounded text-sm transition-colors ${
                      activeTab === 'network'
                        ? 'bg-blue-600 text-white'
                        : 'text-gray-400 hover:text-white hover:bg-gray-800'
                    }`}
                  >
                    <Globe className="w-3 h-3" />
                    Network ({networkLogs.length})
                  </button>
                </div>
              </div>

              {/* Console Controls */}
              {activeTab === 'console' && (
                <div className="flex items-center gap-2">
                  <div className="flex gap-1">
                    {(['all', 'log', 'warn', 'error'] as const).map((f) => (
                      <button
                        key={f}
                        onClick={() => setFilter(f)}
                        className={`px-2 py-1 rounded text-xs transition-colors ${
                          filter === f
                            ? 'bg-gray-700 text-white'
                            : 'text-gray-500 hover:text-gray-300 hover:bg-gray-800'
                        }`}
                      >
                        {f.toUpperCase()}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1 bg-gray-800 rounded px-2">
                    <Search className="w-3 h-3 text-gray-500" />
                    <input
                      type="text"
                      placeholder="Filter..."
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      className="bg-transparent px-1 py-1 text-sm w-32 focus:outline-none"
                    />
                  </div>
                  <button
                    onClick={clearLogs}
                    className="p-1 hover:bg-gray-800 rounded transition-colors"
                    title="Clear logs"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                  <button
                    onClick={() => setShowDevTools(false)}
                    className="p-1 hover:bg-gray-800 rounded transition-colors"
                    title="Hide DevTools"
                  >
                    <ChevronDown className="w-3 h-3" />
                  </button>
                </div>
              )}

              {/* Network Controls */}
              {activeTab === 'network' && (
                <div className="flex items-center gap-2">
                  <button
                    onClick={clearLogs}
                    className="p-1 hover:bg-gray-800 rounded transition-colors"
                    title="Clear logs"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                  <button
                    onClick={() => setShowDevTools(false)}
                    className="p-1 hover:bg-gray-800 rounded transition-colors"
                    title="Hide DevTools"
                  >
                    <ChevronDown className="w-3 h-3" />
                  </button>
                </div>
              )}
            </div>

            {/* Logs Content */}
            <div className="flex-1 overflow-auto p-2 font-mono text-xs">
              {activeTab === 'console' ? (
                <div id="console-panel" role="tabpanel">
                  {consoleLogs.length === 0 ? (
                    <div className="text-gray-600 text-center py-4">No console output yet</div>
                  ) : filteredConsoleLogs.length === 0 ? (
                    <div className="text-gray-600 text-center py-4">
                      No logs match the current filter
                    </div>
                  ) : (
                    filteredConsoleLogs.map((log) => (
                      <DevToolsErrorBoundary key={log.id}>
                        <ConsoleLogEntry log={log} />
                      </DevToolsErrorBoundary>
                    ))
                  )}
                </div>
              ) : (
                <div id="network-panel" role="tabpanel">
                  {networkLogs.length === 0 ? (
                    <div className="text-gray-600 text-center py-4">No network requests yet</div>
                  ) : (
                    networkLogs.map((log) => (
                      <DevToolsErrorBoundary key={log.id}>
                        <NetworkLogEntry log={log} />
                      </DevToolsErrorBoundary>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Show DevTools Button (when hidden) */}
        {!showDevTools && (
          <button
            onClick={() => setShowDevTools(true)}
            className="py-1.5 bg-gray-900 border-t border-gray-700 text-sm hover:bg-gray-800 flex items-center justify-center gap-2"
          >
            <ChevronUp className="w-3 h-3" />
            Show DevTools ({consoleLogs.length} console, {networkLogs.length} network)
          </button>
        )}
      </div>
    </div>
  );
};
