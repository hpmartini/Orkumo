import { useEffect, useRef, useState } from 'react';
import { ResizeHandle, useStoredWidth } from '@hpmartini/agents-ui';
import { X } from 'lucide-react';
import { ModuleMode } from './ModuleMount';

const DEFAULT_WIDTH = 520;

export function CockpitPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [viewport, setViewport] = useState(() => window.innerWidth);
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const compact = viewport < 640;
  const max = Math.max(320, Math.min(1100, viewport - 320));
  const [width, setWidth] = useStoredWidth('orkumo.cockpit.width', DEFAULT_WIDTH, 320, max);
  const close = () => {
    onClose();
    document.getElementById('cockpit-toggle')?.focus();
  };
  const ref = useRef<HTMLDivElement>(null);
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
