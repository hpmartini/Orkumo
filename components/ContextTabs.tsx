import React, { useState, useRef, useEffect, useLayoutEffect, useMemo } from 'react';
import { Plus, ChevronDown, ChevronsLeft, Pencil, FolderTree, Check } from 'lucide-react';
import type { ProjectContext } from '../types';
import { contextRoot, groupByRoot } from '../utils/projectDirs';

/** Whether the tabs cluster by project directory */
const GROUP_KEY = 'devOrbitContextTabsGrouped';

function loadGrouped(): boolean {
  try {
    return localStorage.getItem(GROUP_KEY) === '1';
  } catch {
    return false; // unavailable storage: ungrouped
  }
}

interface ContextTabsProps {
  contexts: ProjectContext[];
  activeId: string | null;
  onSelect: (id: string) => void;
  /** New order of all context ids */
  onReorder: (ids: string[]) => void;
  onEdit: (id: string) => void;
  onCreate: () => void;
  /** Projects and configured project directories, to cluster contexts by directory */
  apps: { id: string; path: string }[];
  projectDirs: string[];
}

/**
 * Priority+: the ids of the tabs whose right edge (px, from the strip's left) passes the strip's
 * width; they leave the strip for the overflow menu, in their order
 */
export function overflowingTabs(tabs: { id: string; right: number }[], width: number): string[] {
  return tabs.filter((t) => t.right > width + 0.5).map((t) => t.id);
}

const MENU_ROW =
  'flex items-center py-1.5 text-sm rounded hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cursor';

/** Project contexts (#97) as tabs in the title bar: click switches, drag sorts, double-click edits */
export const ContextTabs: React.FC<ContextTabsProps> = ({
  contexts,
  activeId,
  onSelect,
  onReorder,
  onEdit,
  onCreate,
  apps,
  projectDirs,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // tabs that do not fit: they stay in the strip invisible (so nothing moves) and list in the menu
  const [hidden, setHidden] = useState<string[]>([]);
  const [menuAt, setMenuAt] = useState<{ top: number; right: number } | null>(null);
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [grouped, setGrouped] = useState(loadGrouped);

  const toggleGrouped = () => {
    const next = !grouped;
    setGrouped(next);
    try {
      localStorage.setItem(GROUP_KEY, next ? '1' : '0');
    } catch {
      // stays in memory only
    }
  };

  /** Tabs in display order; `label` starts a directory cluster. Contexts without one ("Alle") lead. */
  const entries = useMemo(() => {
    const indexed = contexts.map((context, index) => ({ context, index }));
    if (!grouped) return indexed.map((e) => ({ ...e, label: null as string | null }));
    const groups = groupByRoot(
      indexed,
      (e) => contextRoot(e.context.appIds, apps, projectDirs),
      projectDirs
    );
    const other = groups.filter((g) => g.root === null);
    return [...other, ...groups.filter((g) => g.root !== null)].flatMap((g) =>
      g.items.map((e, i) => ({ ...e, label: i === 0 ? g.root : null }))
    );
  }, [contexts, grouped, apps, projectDirs]);

  const measure = () => {
    const strip = containerRef.current;
    if (!strip) return;
    const tabs = [...strip.querySelectorAll<HTMLElement>('[data-context-tab]')].map((el) => ({
      id: el.dataset.contextTab!,
      right: el.offsetLeft - strip.offsetLeft + el.offsetWidth,
    }));
    const next = overflowingTabs(tabs, strip.clientWidth);
    setHidden((prev) => (prev.join() === next.join() ? prev : next));
  };

  useLayoutEffect(() => {
    measure();
    const strip = containerRef.current;
    if (!strip) return;
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [entries]);

  useEffect(() => {
    if (!menuAt) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitemradio"]')?.focus();
    const away = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!menuRef.current?.contains(target) && !moreRef.current?.contains(target)) setMenuAt(null);
    };
    // the menu sits at the button's place of the moment it opened
    const close = () => setMenuAt(null);
    document.addEventListener('mousedown', away);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', away);
      window.removeEventListener('resize', close);
    };
  }, [menuAt]);

  const hiddenSet = new Set(hidden);
  const activeHidden = activeId !== null && hiddenSet.has(activeId);
  const activeName = contexts.find((c) => c.id === activeId)?.name;
  const toggleMenu = () => {
    if (menuAt) return setMenuAt(null);
    const r = moreRef.current!.getBoundingClientRect();
    setMenuAt({ top: r.bottom + 4, right: Math.max(8, window.innerWidth - r.right) });
  };

  const handleDragStart = (e: React.DragEvent, index: number) => {
    setDraggedIndex(index);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', index.toString());
  };

  const handleDragOver = (e: React.DragEvent, index: number) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (draggedIndex !== null && draggedIndex !== index) {
      setDragOverIndex(index);
    }
  };

  const handleDrop = (e: React.DragEvent, toIndex: number) => {
    e.preventDefault();
    if (draggedIndex !== null && draggedIndex !== toIndex) {
      const ids = contexts.map((c) => c.id);
      const [moved] = ids.splice(draggedIndex, 1);
      ids.splice(toIndex, 0, moved);
      onReorder(ids);
    }
    setDraggedIndex(null);
    setDragOverIndex(null);
  };

  const handleDragEnd = () => {
    setDraggedIndex(null);
    setDragOverIndex(null);
  };

  return (
    <div className="flex min-w-0 items-center bg-gray-900 h-10">
      <div
        ref={containerRef}
        role="tablist"
        aria-label="Contexts"
        className="min-w-0 flex-1 flex items-center overflow-hidden"
      >
        {entries.map(({ context, index, label }) => {
          const isActive = activeId === context.id;
          const away = hiddenSet.has(context.id);
          return (
            <React.Fragment key={context.id}>
              {label && (
                <span
                  className={`flex items-center h-10 px-2 shrink-0 border-r border-gray-800 text-[10px] font-medium uppercase tracking-wide text-gray-500 ${away ? 'invisible' : ''}`}
                  aria-hidden={away || undefined}
                  title={label}
                >
                  {label.split('/').filter(Boolean).pop()}
                </span>
              )}
              <div
                draggable={!grouped}
                onDragStart={(e) => handleDragStart(e, index)}
                onDragOver={(e) => handleDragOver(e, index)}
                onDragLeave={() => setDragOverIndex(null)}
                onDrop={(e) => handleDrop(e, index)}
                onDragEnd={handleDragEnd}
                onClick={() => onSelect(context.id)}
                onDoubleClick={() => onEdit(context.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelect(context.id);
                  }
                }}
                data-context-tab={context.id}
                aria-hidden={away || undefined}
                className={`group relative flex items-center gap-2 px-3 h-10 min-w-[120px] max-w-[220px] cursor-pointer border-r border-gray-800 shrink-0 transition-colors ${away ? 'invisible' : ''} ${
                  isActive
                    ? 'bg-gray-800 text-white'
                    : 'bg-gray-900 text-gray-400 hover:bg-gray-850 hover:text-gray-200'
                } ${draggedIndex === index ? 'opacity-50' : ''} ${
                  dragOverIndex === index ? 'bg-blue-900/30' : ''
                }`}
                role="tab"
                aria-selected={isActive}
                tabIndex={away ? -1 : 0}
                title={index < 9 ? `${context.name} (⌘${index + 1})` : context.name}
              >
                {isActive && <div className="absolute top-0 left-0 right-0 h-0.5 bg-blue-500" />}

                <div
                  className={`w-2 h-2 rounded-full shrink-0 ${isActive ? 'bg-blue-400' : 'bg-gray-500'}`}
                />

                <span className="truncate text-sm flex-1">{context.name}</span>

                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onEdit(context.id);
                  }}
                  className="p-0.5 rounded opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-gray-700 text-gray-500 hover:text-white transition-all"
                  aria-label={`Edit context ${context.name}`}
                >
                  <Pencil size={12} />
                </button>
              </div>
            </React.Fragment>
          );
        })}
      </div>

      {hidden.length > 0 && (
        <button
          ref={moreRef}
          type="button"
          onClick={toggleMenu}
          aria-haspopup="menu"
          aria-expanded={!!menuAt}
          aria-label={`${hidden.length} more contexts${activeHidden ? `, active: ${activeName}` : ''}`}
          title={`${hidden.length} more contexts`}
          data-context-more
          className={`flex items-center gap-1 px-2 h-full shrink-0 border-l border-gray-800 text-sm hover:bg-gray-800 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cursor ${
            activeHidden ? 'bg-gray-800 text-white' : 'text-gray-400'
          }`}
        >
          {/* the active context stays named in the bar even when its tab had to leave */}
          {activeHidden && <span className="max-w-[140px] truncate">{activeName}</span>}
          <span className="tabular-nums text-xs text-gray-400">+{hidden.length}</span>
          <ChevronDown size={14} aria-hidden />
        </button>
      )}
      {menuAt && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="More contexts"
          style={{ top: menuAt.top, right: menuAt.right }}
          onKeyDown={(e) => {
            // Escape ends here, not in the views below; Tab leaves and closes
            if (e.key === 'Escape') {
              e.stopPropagation();
              setMenuAt(null);
              moreRef.current?.focus();
              return;
            }
            if (e.key === 'Tab') {
              // focus back on the button first: Tab then moves on from there, not from <body>
              moreRef.current?.focus();
              return setMenuAt(null);
            }
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            e.preventDefault();
            const items = [
              ...(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []),
            ];
            const i = items.indexOf(document.activeElement as HTMLElement);
            items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
          }}
          className="fixed z-[60] min-w-48 max-w-72 max-h-[60vh] overflow-y-auto py-1 rounded-md border border-gray-700 bg-gray-900 shadow-lg shadow-black/40"
        >
          {contexts
            .filter((c) => hiddenSet.has(c.id))
            .map((c) => (
              // a context out of the bar keeps what its tab offers: select, edit, a new place
              <div key={c.id} className="flex items-center pr-1">
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={c.id === activeId}
                  onClick={() => {
                    setMenuAt(null);
                    onSelect(c.id);
                  }}
                  className={`${MENU_ROW} flex-1 min-w-0 gap-2 px-3 text-left text-gray-200`}
                >
                  <Check
                    size={13}
                    aria-hidden
                    className={c.id === activeId ? 'text-blue-400' : 'invisible'}
                  />
                  <span className="truncate">{c.name}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuAt(null);
                    onEdit(c.id);
                  }}
                  className={`${MENU_ROW} px-1.5 text-gray-500 hover:text-white`}
                  aria-label={`Edit context ${c.name}`}
                  title="Edit"
                >
                  <Pencil size={12} />
                </button>
                {/* the bar sorts by drag; ungrouped only, as the tabs */}
                {!grouped && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuAt(null);
                      onReorder([c.id, ...contexts.map((x) => x.id).filter((id) => id !== c.id)]);
                    }}
                    className={`${MENU_ROW} px-1.5 text-gray-500 hover:text-white`}
                    aria-label={`Move context ${c.name} to the front`}
                    title="Move to the front"
                  >
                    <ChevronsLeft size={12} />
                  </button>
                )}
              </div>
            ))}
        </div>
      )}

      <button
        onClick={toggleGrouped}
        className={`px-2 h-full hover:bg-gray-800 hover:text-white shrink-0 border-l border-gray-800 ${
          grouped ? 'text-blue-400' : 'text-gray-400'
        }`}
        aria-label="Group contexts by project directory"
        aria-pressed={grouped}
        title="Group by project directory"
      >
        <FolderTree size={16} />
      </button>

      <button
        onClick={onCreate}
        className="px-2 h-full hover:bg-gray-800 text-gray-400 hover:text-white shrink-0 border-l border-gray-800"
        aria-label="New context"
        title="New context"
      >
        <Plus size={16} />
      </button>
    </div>
  );
};
