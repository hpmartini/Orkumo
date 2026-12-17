import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ResizeHandle, useStoredWidth } from '@hpmartini/agents-ui';
import { X } from 'lucide-react';
import { ModuleMode } from './ModuleMount';

const DEFAULT_WIDTH = 520;
/** Below this the contents of the panel get cramped, so it stops giving way to the chat */
const MIN_MAX_WIDTH = 360;
const ACTIVITY_BAR = 48;
/** A chat pane this wide leaves its input 480px */
const CHAT_MIN = 590;
/** The agents rail, or the column a `rail` mode lists its items in; only one of them is shown */
const RAIL = '[data-focus-zone="rail"], [data-rail-outlet]';

/** Width of the rail beside the panel, 0 while it is collapsed or the view has none */
function useRailWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const row = ref.current?.parentElement;
    if (!row) return;
    const sizes = new ResizeObserver(() => sync());
    // Only until a rail is there: after that its size tells, also when a route swaps or removes it
    const arrival = new MutationObserver(() => row.querySelector(RAIL) && sync());
    const sync = () => {
      const rails = [...row.querySelectorAll<HTMLElement>(RAIL)];
      arrival.disconnect();
      if (rails.length === 0) arrival.observe(row, { childList: true, subtree: true });
      // observing an element again is a no-op
      for (const rail of rails) sizes.observe(rail);
      setWidth(Math.max(0, ...rails.map((rail) => rail.offsetWidth)));
    };
    sync();
    return () => {
      sizes.disconnect();
      arrival.disconnect();
    };
  }, [ref]);
  return width;
}

export function CockpitPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [viewport, setViewport] = useState(() => window.innerWidth);
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const compact = viewport < 640;
  const ref = useRef<HTMLDivElement>(null);
  const rail = useRailWidth(ref);
  // The stored width stays as chosen, so a larger window brings it back
  const max = Math.max(MIN_MAX_WIDTH, Math.min(1100, viewport - ACTIVITY_BAR - rail - CHAT_MIN));
  const [width, setWidth] = useStoredWidth('orkumo.cockpit.width', DEFAULT_WIDTH, 320, max);
  const close = () => {
    onClose();
    document.getElementById('cockpit-toggle')?.focus();
  };
  // The views beside the panel are absolutely positioned: the row's margin makes room for the panel
  useEffect(() => {
    const row = ref.current?.parentElement;
    if (!row) return;
    row.style.setProperty('--cockpit-inset', open && !compact ? `${width}px` : '0px');
    return () => {
      row.style.removeProperty('--cockpit-inset');
    };
  }, [open, compact, width]);
  return (
    <div
      ref={ref}
      className={
        open ? 'absolute top-0 bottom-0 right-0 z-20 flex min-h-0 max-sm:inset-0' : 'hidden'
      }
    >
      {!compact && (
        <ResizeHandle
          edge="left"
          label="Resize Cockpit panel"
          width={width}
          min={320}
          max={max}
          onChange={setWidth}
          onReset={() => setWidth(DEFAULT_WIDTH)}
        />
      )}
      <aside
        id="cockpit-panel"
        aria-label="Cockpit panel"
        className="flex min-h-0 flex-col overflow-hidden bg-gray-900"
        style={{ width: compact ? '100%' : width }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.defaultPrevented) {
            event.stopPropagation();
            close();
          }
        }}
      >
        <header className="flex shrink-0 justify-end border-b border-gray-800 px-2 py-1">
          <button
            type="button"
            aria-label="Close Cockpit"
            title="Close Cockpit"
            onClick={close}
            className="rounded p-1 text-gray-400 hover:bg-gray-800 hover:text-white focus-visible:outline focus-visible:outline-blue-400"
          >
            <X size={15} aria-hidden />
          </button>
        </header>
        <ModuleMode id="cockpit" active={open} inPane />
      </aside>
    </div>
  );
}
