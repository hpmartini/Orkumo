import { useEffect, useCallback, useMemo } from 'react';
import { KeyboardShortcut, KeyboardShortcuts, DEFAULT_KEYBOARD_SHORTCUTS } from '../types';

interface ShortcutAction {
  id: keyof KeyboardShortcuts;
  handler: () => void;
}

interface UseKeyboardShortcutsOptions {
  shortcuts: KeyboardShortcuts | null | undefined;
  actions: ShortcutAction[];
  enabled?: boolean;
}

/**
 * Saved shortcuts over the defaults, known actions only: a settings file from before an action
 * existed gets its default, one of a removed action (sidebar shortcuts, #119) is dropped
 */
export function withDefaultShortcuts(
  stored: Partial<KeyboardShortcuts> | null | undefined
): KeyboardShortcuts {
  const merged = { ...DEFAULT_KEYBOARD_SHORTCUTS };
  for (const id of Object.keys(merged) as (keyof KeyboardShortcuts)[]) {
    const saved = stored?.[id];
    if (saved && typeof saved.key === 'string') merged[id] = saved;
  }
  return merged;
}

/**
 * Format a shortcut for display (e.g., "⌘1" or "Ctrl+1")
 */
export function formatShortcut(shortcut: KeyboardShortcut): string {
  const isMac =
    typeof navigator !== 'undefined' && navigator.platform.toUpperCase().indexOf('MAC') >= 0;
  const parts: string[] = [];

  if (shortcut.modifiers?.ctrl) {
    parts.push(isMac ? '⌃' : 'Ctrl');
  }
  if (shortcut.modifiers?.alt) {
    parts.push(isMac ? '⌥' : 'Alt');
  }
  if (shortcut.modifiers?.shift) {
    parts.push(isMac ? '⇧' : 'Shift');
  }
  if (shortcut.modifiers?.meta) {
    parts.push(isMac ? '⌘' : 'Ctrl');
  }

  // Format the key
  let key = shortcut.key.toUpperCase();
  if (key === ' ') key = 'Space';

  parts.push(key);

  return isMac ? parts.join('') : parts.join('+');
}

/**
 * Check if a keyboard event matches a shortcut
 */
function matchesShortcut(event: KeyboardEvent, shortcut: KeyboardShortcut): boolean {
  const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;

  // Check the key (case-insensitive)
  if (event.key.toLowerCase() !== shortcut.key.toLowerCase()) {
    return false;
  }

  // Check modifiers
  const modifiers = shortcut.modifiers || {};

  // For meta/ctrl, we check both on Mac (cmd) and non-Mac (ctrl)
  const expectMeta = modifiers.meta || false;
  const expectCtrl = modifiers.ctrl || false;

  // On Mac, meta key is Cmd. On other platforms, we treat meta shortcuts as Ctrl
  if (isMac) {
    if (expectMeta && !event.metaKey) return false;
    if (!expectMeta && event.metaKey) return false;
    if (expectCtrl && !event.ctrlKey) return false;
    if (!expectCtrl && event.ctrlKey) return false;
  } else {
    // On non-Mac, both meta and ctrl shortcuts use Ctrl key
    const needsCtrl = expectMeta || expectCtrl;
    if (needsCtrl && !event.ctrlKey) return false;
    if (!needsCtrl && event.ctrlKey) return false;
  }

  if ((modifiers.alt || false) !== event.altKey) return false;
  if ((modifiers.shift || false) !== event.shiftKey) return false;

  return true;
}

/**
 * Hook to handle keyboard shortcuts globally
 */
export function useKeyboardShortcuts({
  shortcuts,
  actions,
  enabled = true,
}: UseKeyboardShortcutsOptions): void {
  // Merge stored shortcuts with defaults (stored shortcuts override defaults, but new defaults are added)
  const effectiveShortcuts = useMemo(() => withDefaultShortcuts(shortcuts), [shortcuts]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (!enabled) return;

      // Typing in a field (inputs, the composer, a terminal's hidden textarea) keeps plain keys;
      // a Cmd chord never types (Cmd+, from a terminal opens the settings). Off macOS Ctrl stays
      // with a terminal, where it is readline's
      const target = event.target as HTMLElement;
      const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
      const chord = isMac ? event.metaKey : event.ctrlKey && !target.closest?.('.xterm');
      if (
        !chord &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable ||
          // Plain-key shortcuts must not fire from buttons inside an open dialog (palette, composer)
          target.closest?.('[role="dialog"][aria-modal="true"]'))
      ) {
        return;
      }

      // Check each registered action
      for (const action of actions) {
        const shortcut = effectiveShortcuts[action.id];
        if (shortcut && matchesShortcut(event, shortcut)) {
          event.preventDefault();
          event.stopPropagation();
          action.handler();
          return;
        }
      }
    },
    [enabled, actions, effectiveShortcuts]
  );

  useEffect(() => {
    document.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => {
      document.removeEventListener('keydown', handleKeyDown, { capture: true });
    };
  }, [handleKeyDown]);

  // Keys typed into the built-in browser (a native view) never reach this document: Electron
  // hands the Cmd/Ctrl chords back by action id (electron/browserViewNav.js)
  const browserView = typeof window !== 'undefined' ? window.electronAPI?.browserView : undefined;
  useEffect(() => {
    if (!browserView?.setAppChords) return;
    browserView.setAppChords(
      enabled
        ? actions.flatMap(({ id }) => {
            const s = effectiveShortcuts[id];
            const m = s?.modifiers ?? {};
            return s && (m.meta || m.ctrl)
              ? [
                  {
                    id,
                    key: s.key,
                    meta: !!m.meta,
                    ctrl: !!m.ctrl,
                    alt: !!m.alt,
                    shift: !!m.shift,
                  },
                ]
              : [];
          })
        : []
    );
    return browserView.onAppChord?.((id) => {
      actions.find((a) => a.id === id)?.handler();
    });
  }, [browserView, enabled, actions, effectiveShortcuts]);
}

/**
 * Get the shortcut string for a specific action
 */
export function getShortcutString(
  shortcuts: KeyboardShortcuts | null | undefined,
  actionId: keyof KeyboardShortcuts
): string {
  const shortcut = withDefaultShortcuts(shortcuts)[actionId];
  return shortcut ? formatShortcut(shortcut) : '';
}
