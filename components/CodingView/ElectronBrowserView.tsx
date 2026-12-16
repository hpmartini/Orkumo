import { useEffect, useRef, useCallback, useState, useId } from 'react';
import { RefreshCw, ExternalLink, AlertCircle } from 'lucide-react';
import {
  BrowserToolbar,
  normalizeAddress,
  type BrowserChromeProps,
  type Viewport,
} from './BrowserToolbar';

interface ElectronBrowserViewProps extends BrowserChromeProps {
  url: string;
  appId: string;
  /** Workspace pane id: a remount (split, move) takes the native view over with its page and history */
  viewKey?: string;
}

/**
 * A pane that is split or moved unmounts and mounts again in the same commit; only such a
 * remount takes its view over. Kept short so a tab opened later under a freed pane id
 * (closed tab) never shows the closed tab's page.
 */
const REMOUNT_GRACE_MS = 100;
const pendingDestroy = new Map<string, ReturnType<typeof setTimeout>>();
const HIDDEN = { x: 0, y: 0, width: 0, height: 0 };

const VIEWPORT_WIDTHS: Record<Viewport, number | null> = {
  desktop: null,
  tablet: 768,
  mobile: 375,
};

/**
 * ElectronBrowserView - Renders an embedded Chromium browser using Electron's BrowserView
 * This provides access to real Chrome DevTools instead of simulated console/network logs.
 */
export const ElectronBrowserView = ({
  url,
  appId,
  viewKey,
  onNavigated,
  autoFocusAddress: _autoFocusAddress,
  onActivate,
  ...chrome
}: ElectronBrowserViewProps) => {
  const containerRef = useRef<HTMLDivElement>(null);
  // Views without an app (agent workspace browser panes) still need a unique native view id
  const fallbackId = useId();
  const viewIdRef = useRef<string>(
    viewKey ? `browser-pane-${viewKey}` : `browser-view-${appId || fallbackId}`
  );
  const [viewport, setViewport] = useState<Viewport>('desktop');
  const [currentUrl, setCurrentUrl] = useState(url);
  // Create reads the latest url without depending on it: a url change navigates (effect below), no rebuild
  const urlRef = useRef(url);
  urlRef.current = url;
  const [urlError, setUrlError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [devToolsOpen, setDevToolsOpen] = useState(false);
  const [history, setHistory] = useState({ canGoBack: false, canGoForward: false });
  // Address the view is at: a reported navigation comes back as `url` and must not load again.
  // Starts at `url`: creating the view loads it (or keeps the page of a view taken over)
  const viewUrlRef = useRef<string | null>(url || null);
  const onNavigatedRef = useRef(onNavigated);
  onNavigatedRef.current = onNavigated;
  const onActivateRef = useRef(onActivate);
  onActivateRef.current = onActivate;

  const api = window.electronAPI?.browserView;

  // Calculate bounds based on container position and viewport
  const calculateBounds = useCallback(() => {
    const container = containerRef.current;
    if (!container) return null;

    const rect = container.getBoundingClientRect();
    const viewportWidth = VIEWPORT_WIDTHS[viewport];

    // For non-desktop viewports, center the content
    let width = rect.width;
    let x = rect.x;

    if (viewportWidth && viewportWidth < rect.width) {
      width = viewportWidth;
      x = rect.x + (rect.width - viewportWidth) / 2;
    }

    return {
      x: Math.round(x),
      y: Math.round(rect.y),
      width: Math.round(width),
      height: Math.round(rect.height),
    };
  }, [viewport]);

  const lastBoundsRef = useRef('');
  const updateBounds = useCallback(() => {
    // The native view paints above all HTML: collapse it while a modal is open (#140),
    // unless that modal is the one showing this view (PR modal, MAPLE#497)
    const covered = [...document.querySelectorAll('[aria-modal="true"]')].some(
      (modal) => !modal.contains(containerRef.current)
    );
    const bounds = covered ? HIDDEN : calculateBounds();
    // body mutations fire constantly (terminals); only send real changes over IPC
    const key = JSON.stringify(bounds);
    if (bounds && key !== lastBoundsRef.current) {
      lastBoundsRef.current = key;
      api?.resize(viewIdRef.current, bounds).catch(console.error);
    }
  }, [api, calculateBounds]);
  const updateBoundsRef = useRef(updateBounds);
  updateBoundsRef.current = updateBounds;

  // Create BrowserView on mount
  useEffect(() => {
    if (!api) {
      setError('BrowserView API not available');
      setIsLoading(false);
      return;
    }

    const viewId = viewIdRef.current;
    let mounted = true;
    const remount = pendingDestroy.has(viewId);
    clearTimeout(pendingDestroy.get(viewId));
    pendingDestroy.delete(viewId);

    const initBrowserView = async () => {
      const bounds = calculateBounds();
      if (!bounds) return;

      setIsLoading(true);
      setError(null);

      // A view main still holds under this id (closed pane, reloaded renderer) is not this pane's
      if (viewKey && !remount) await api.destroy(viewId).catch(() => undefined);
      if (!mounted) return;

      // Create the BrowserView
      const createResult = await api.create(viewId, bounds);
      if (!mounted) return;
      // Until now main had no view to resize: changes sent meanwhile are lost, send the current bounds
      lastBoundsRef.current = '';
      updateBoundsRef.current();

      if (!createResult.success) {
        // If view already exists, try to use it
        if (createResult.error !== 'View already exists') {
          setError(createResult.error || 'Failed to create browser view');
          setIsLoading(false);
          return;
        }
        // This pane's own view, kept over a remount: main re-reported its page and history
        if (remount) {
          setIsLoading(false);
          return;
        }
      }

      // Navigate to URL
      const url = urlRef.current;
      if (url) {
        const navResult = await api.navigate(viewId, url);
        if (!mounted) return;

        if (!navResult.success) {
          setError(navResult.error || 'Failed to navigate');
        }
      }

      setIsLoading(false);
    };

    initBrowserView().catch((err: unknown) => {
      if (!mounted) return;
      setError(err instanceof Error ? err.message : String(err));
      setIsLoading(false);
    });

    // Cleanup on unmount; a pane's view only hides first, the pane may mount again (split)
    return () => {
      mounted = false;
      if (!viewKey) {
        api.destroy(viewId).catch(console.error);
        return;
      }
      api.resize(viewId, HIDDEN).catch(console.error);
      pendingDestroy.set(
        viewId,
        setTimeout(() => {
          pendingDestroy.delete(viewId);
          api.destroy(viewId).catch(console.error);
        }, REMOUNT_GRACE_MS)
      );
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- created once per view; url changes navigate below
  }, [api]);

  // Update bounds when container resizes or viewport changes
  useEffect(() => {
    if (!api || !containerRef.current) return;

    lastBoundsRef.current = '';
    // Initial update
    updateBounds();

    // Use ResizeObserver to track container size changes
    const observer = new ResizeObserver(() => {
      updateBounds();
    });

    observer.observe(containerRef.current);
    const modalObserver = new MutationObserver(updateBounds);
    modalObserver.observe(document.body, { childList: true, subtree: true });

    // Also listen for window resize/scroll events
    window.addEventListener('resize', updateBounds);
    window.addEventListener('scroll', updateBounds, true);

    return () => {
      observer.disconnect();
      modalObserver.disconnect();
      window.removeEventListener('resize', updateBounds);
      window.removeEventListener('scroll', updateBounds, true);
    };
  }, [api, updateBounds]);

  // Handle URL changes
  useEffect(() => {
    if (!api || !url || url === viewUrlRef.current) return;

    const viewId = viewIdRef.current;
    api.navigate(viewId, url).catch(console.error);
    setCurrentUrl(url);
  }, [api, url]);

  // Navigations inside the view (links, back/forward) update the url field and history buttons
  useEffect(
    () =>
      api?.onNavigate?.(({ viewId, url: navUrl, canGoBack, canGoForward }) => {
        if (viewId !== viewIdRef.current) return;
        viewUrlRef.current = navUrl;
        onNavigatedRef.current?.(navUrl);
        setCurrentUrl(navUrl);
        setUrlError(null);
        setHistory({ canGoBack, canGoForward });
      }),
    [api]
  );

  useEffect(
    () =>
      api?.onFocus?.((viewId) => {
        if (viewId === viewIdRef.current) onActivateRef.current?.();
      }),
    [api]
  );

  const go = (direction: 'back' | 'forward') => {
    api?.go(viewIdRef.current, direction).catch(console.error);
  };

  const handleRefresh = async () => {
    if (!api) return;

    // Only http(s): never javascript: or data: URIs; a missing scheme is added
    const next = normalizeAddress(currentUrl);
    if (!next) {
      setUrlError('Only http and https addresses can be opened');
      return;
    }
    setUrlError(null);
    setCurrentUrl(next);

    const viewId = viewIdRef.current;

    // If URL changed, navigate to new URL
    if (next !== (viewUrlRef.current ?? url)) {
      const result = await api.navigate(viewId, next);
      if (!result.success) {
        setUrlError(result.error || 'Failed to navigate');
      }
    } else {
      // Just refresh
      api.refresh(viewId).catch(console.error);
    }
  };

  const handleOpenDevTools = async () => {
    if (!api) return;

    const viewId = viewIdRef.current;
    const result = await api.openDevTools(viewId);
    if (result.success) {
      setDevToolsOpen(true);
    }
  };

  const handleCloseDevTools = async () => {
    if (!api) return;

    const viewId = viewIdRef.current;
    const result = await api.closeDevTools(viewId);
    if (result.success) {
      setDevToolsOpen(false);
    }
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
          setUrlError(null);
        }}
        onSubmit={handleRefresh}
        loading={isLoading}
        urlError={urlError}
        viewport={viewport}
        onViewportChange={setViewport}
        devToolsOpen={devToolsOpen}
        onToggleDevTools={devToolsOpen ? handleCloseDevTools : handleOpenDevTools}
        history={history}
        onGo={go}
      />

      {/* BrowserView Container */}
      <div
        ref={containerRef}
        className="flex-1 bg-white relative"
        style={
          {
            // The BrowserView is positioned absolutely by Electron
            // This container just marks where it should appear
          }
        }
      >
        {/* Error overlay */}
        {error && (
          <div className="absolute inset-0 flex items-center justify-center bg-gray-900/90 z-10">
            <div className="text-center text-red-400">
              <AlertCircle className="w-12 h-12 mx-auto mb-3" />
              <div className="text-lg font-medium mb-2">Browser Preview Error</div>
              <div className="text-sm">{error}</div>
            </div>
          </div>
        )}

        {/* Loading overlay */}
        {isLoading && !error && (
          <div className="absolute inset-0 flex items-center justify-center bg-gray-900/50 z-10">
            <RefreshCw className="w-8 h-8 animate-spin text-blue-400" />
          </div>
        )}
      </div>
    </div>
  );
};
