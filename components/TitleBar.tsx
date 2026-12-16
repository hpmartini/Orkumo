import React, { useState, useEffect } from 'react';
import { Bot, PanelRight, Rocket, Search } from 'lucide-react';
import { isElectron } from '../utils/apiConfig';
import { GENERAL_DIRECTOR_EVENT } from '@hpmartini/agents-ui';
import { PALETTE_SHORTCUT } from './CommandPalette/CommandPaletteProvider';

type TitleBarProps = {
  /** The rocket opens the dashboard */
  onOpenDashboard: () => void;
  /** Search button at the right edge */
  onOpenPalette: () => void;
  /** Receives the element the agent tab strip renders into (AgentsView `tabsOutlet`) */
  onTabsOutlet: (el: HTMLElement | null) => void;
  cockpit?: { open: boolean; toggle: () => void };
};

export const TitleBar: React.FC<TitleBarProps> = ({
  onOpenDashboard,
  onOpenPalette,
  onTabsOutlet,
  cockpit,
}) => {
  // Track fullscreen state to hide traffic light spacer when in fullscreen
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    // Use Electron IPC for fullscreen detection (works with native macOS fullscreen)
    const electronAPI = window.electronAPI;

    if (electronAPI?.onFullscreenChange) {
      // Get initial state
      electronAPI.getFullscreenState?.().then((state: boolean) => {
        setIsFullscreen(state);
      });

      // Subscribe to changes
      const cleanup = electronAPI.onFullscreenChange((fullscreen: boolean) => {
        setIsFullscreen(fullscreen);
      });

      return cleanup;
    }

    // Fallback for non-Electron: use document.fullscreenElement
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    setIsFullscreen(!!document.fullscreenElement);

    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
    };
  }, []);

  // Show traffic light spacer only in Electron and NOT in fullscreen
  const showTrafficLightSpacer = isElectron && !isFullscreen;

  return (
    <div
      className="fixed top-0 left-0 right-0 h-10 bg-gray-900 border-b border-gray-800 flex items-center z-50"
      style={
        {
          // Make the titlebar draggable (macOS window dragging) - only in Electron
          WebkitAppRegion: isElectron ? 'drag' : undefined,
        } as React.CSSProperties
      }
    >
      {/* Traffic light spacer for macOS - only in Electron and not fullscreen */}
      {showTrafficLightSpacer && <div className="w-[78px] shrink-0" />}

      {/* App logo - always visible, flush left in fullscreen */}
      <button
        onClick={onOpenDashboard}
        className={`flex items-center gap-2 shrink-0 h-full text-blue-500 hover:text-blue-300 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cursor ${showTrafficLightSpacer ? 'px-3' : 'pl-3 pr-2'}`}
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        title="Dashboard"
        aria-label="Open dashboard"
      >
        <Rocket size={18} />
      </button>

      {/* Agent tabs (AgentsView portals its tab strip here) - not draggable so tabs are
          clickable; the free space after them drags. `agents-ui` scopes the package styles */}
      <div
        ref={onTabsOutlet}
        data-title-tabs
        className="agents-ui flex items-center h-full min-w-0"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      />
      <div className="flex-1 h-full" />

      <button
        onClick={onOpenPalette}
        className="mr-2 flex items-center gap-2 shrink-0 px-2 py-1 rounded border border-gray-700 bg-gray-950 text-xs text-gray-400 hover:text-white hover:border-gray-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cursor"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        title="Command palette"
        aria-label={`Command palette (${PALETTE_SHORTCUT})`}
      >
        <Search size={13} aria-hidden />
        <span className="hidden sm:inline">Search</span>
        <kbd className="font-mono text-[11px] text-gray-500">{PALETTE_SHORTCUT}</kbd>
      </button>
      {cockpit && (
        <button
          id="cockpit-toggle"
          type="button"
          onClick={cockpit.toggle}
          aria-expanded={cockpit.open}
          aria-controls="cockpit-panel"
          aria-label="Cockpit"
          aria-keyshortcuts="Meta+Shift+Y Control+Shift+Y"
          title="Toggle Cockpit panel (Ctrl/⌘+Shift+Y)"
          className="mr-2 flex items-center gap-1.5 shrink-0 px-2 py-1 rounded border border-gray-700 bg-gray-950 text-xs text-gray-400 hover:text-white hover:border-gray-600 aria-expanded:border-blue-400 aria-expanded:text-blue-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cursor"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          <PanelRight size={13} aria-hidden />
          <span className="hidden sm:inline">Cockpit</span>
        </button>
      )}
      {/* Main agent (#252): the dialog lives in AgentsView, which is mounted in every view */}
      <button
        onClick={() => window.dispatchEvent(new Event(GENERAL_DIRECTOR_EVENT))}
        className="mr-2 flex items-center gap-1.5 shrink-0 px-2 py-1 rounded border border-gray-700 bg-gray-950 text-xs text-gray-400 hover:text-white hover:border-gray-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cursor"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        title="General Director"
        aria-label="Open General Director"
      >
        <Bot size={13} aria-hidden />
        <span className="hidden sm:inline">GD</span>
      </button>
    </div>
  );
};
