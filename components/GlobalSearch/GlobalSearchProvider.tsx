import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  isMac,
  SEARCH_SHORTCUT,
  useCommandPalette,
  useRegisterCommands,
} from '../CommandPalette/CommandPaletteProvider';
import type { PaletteCommand } from '../../utils/commandPalette';
import { GlobalSearch } from './GlobalSearch';

/**
 * Cmd/Ctrl+K: the app-wide search over sessions, agents, transcripts, cockpit, history, memories
 * and agent files, plus palette commands. Needs a router and a CommandPaletteProvider above it.
 */
export const GlobalSearchProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isOpen, setIsOpen] = useState(false);
  const { getCommands } = useCommandPalette();
  const navigate = useNavigate();
  const open = useCallback(() => setIsOpen(true), []);
  const close = useCallback(() => setIsOpen(false), []);

  const commands = useMemo<PaletteCommand[]>(
    () => [
      {
        id: 'search.everywhere',
        title: 'Search everywhere',
        group: 'Search',
        scope: 'command',
        keywords: 'find global sessions agents transcripts cockpit history memories files',
        shortcut: SEARCH_SHORTCUT,
        run: open,
      },
    ],
    [open]
  );
  useRegisterCommands('global-search', commands);

  // Same rules as the palette chord: capture phase, works in the xterm, recorder sees it first
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.('[data-shortcut-recorder]')) return;
      const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      // Ctrl+K is readline kill-line in a terminal; there Windows/Linux need Ctrl+Shift+K
      const inTerminal = !isMac && (e.target as HTMLElement | null)?.closest?.('.xterm');
      const chord = e.key.toLowerCase() === 'k' && (inTerminal ? e.shiftKey : !e.shiftKey);
      if (mod && !e.altKey && chord) {
        e.preventDefault();
        e.stopPropagation();
        setIsOpen(true);
      }
    };
    document.addEventListener('keydown', handler, { capture: true });
    return () => document.removeEventListener('keydown', handler, { capture: true });
  }, []);

  const openSession = useCallback(
    (attachId: string) => navigate(`/agents?attach=${encodeURIComponent(attachId)}`),
    [navigate]
  );

  return (
    <>
      {children}
      <GlobalSearch
        open={isOpen}
        onClose={close}
        getCommands={getCommands}
        onOpenSession={openSession}
      />
    </>
  );
};
