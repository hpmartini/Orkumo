import type { KeyboardShortcut, KeyboardShortcuts } from '../types';

/**
 * Keys Orkumo, agents-ui, the Electron menu and the terminal already use, per platform. A
 * configurable shortcut must not take one of them silently: the settings refuse such a binding
 * and name the owner. Chords are normalised by `chordOf` (`Meta` = Cmd on macOS; off macOS a
 * `meta` shortcut is Ctrl, as `useKeyboardShortcuts` matches it).
 *
 * `scope: 'focus'` marks keys that belong to an embedded editor only while it has the focus
 * (VS Code in the Web-IDE): there the editor keeps them, outside it Orkumo's binding applies.
 * They are listed (docs/PR conflict list), never blocking.
 */
export interface ReservedChord {
  chord: string;
  owner: string;
  platform: 'mac' | 'other' | 'all';
  scope?: 'focus';
  /** The configurable action that is this key's owner (it may keep its own key) */
  action?: keyof KeyboardShortcuts;
}

const all = (chord: string, owner: string): ReservedChord => ({ chord, owner, platform: 'all' });
const mac = (chord: string, owner: string, scope?: 'focus'): ReservedChord => ({
  chord,
  owner,
  platform: 'mac',
  scope,
});
const other = (chord: string, owner: string, scope?: 'focus'): ReservedChord => ({
  chord,
  owner,
  platform: 'other',
  scope,
});

/** Mod chord on both platforms: Cmd on macOS, Ctrl elsewhere */
const mod = (rest: string, owner: string): ReservedChord[] => [
  mac(`Meta+${rest}`, owner),
  other(`Ctrl+${rest}`, owner),
];

export const RESERVED_CHORDS: ReservedChord[] = [
  // Electron application menu (electron/menu.js)
  ...mod(',', 'Settings (menu)').map((r) => ({ ...r, action: 'openSettingsAlt' as const })),
  // agents-ui closes the tab on Cmd+W in a terminal too (terminalKeys.ts); off macOS Ctrl+W there stays readline's
  { ...mac('Meta+W', 'Close current tab'), action: 'closeTab' as const },
  ...mod('R', 'Refresh (menu)'),
  ...mod('C', 'Copy'),
  ...mod('V', 'Paste'),
  ...mod('X', 'Cut'),
  ...mod('A', 'Select all'),
  ...mod('Z', 'Undo'),
  ...mod('Shift+Z', 'Redo'),
  mac('Meta+Q', 'Quit'),
  mac('Meta+H', 'Hide Orkumo'),
  mac('Meta+Alt+H', 'Hide others'),
  mac('Meta+M', 'Minimize'),
  ...mod('Alt+I', 'Developer tools (menu)'),
  ...mod('0', 'Actual size (menu)'),
  ...mod('=', 'Zoom in (menu)'),
  ...mod('-', 'Zoom out (menu)'),
  // App shell and agents view (labels/panels.ts shortcut overlay, App.tsx, CodeView)
  ...mod('P', 'Command palette'),
  ...mod('K', 'Global search'),
  ...mod('Shift+K', 'Global search (inside a terminal on Windows/Linux)'),
  ...mod('Shift+F', 'Rail: search agents, PRs and issues'),
  ...mod('N', 'New task'),
  ...mod('B', 'Hide / show the side panel'),
  ...mod('O', 'Code: folder picker'),
  ...mod('Alt+N', 'Chat pane: new thread'),
  ...mod('Alt+B', 'Chat pane: thread list'),
  ...mod('Enter', 'Composer: dispatch'),
  ...mod('Shift+Enter', 'Composer: dispatch and attach'),
  ...'123456789'.split('').map((n) => mac(`Meta+${n}`, `Agent tab ${n}`)),
  ...'123456789'.split('').map((n) => all(`Ctrl+${n}`, `Mode ${n}`)),
  ...'123456789'.split('').map((n) => all(`Alt+${n}`, `Attach session ${n}`)),
  all('Ctrl+S', 'Rail: cycle grouping'),
  all('Ctrl+T', 'Rail: pin / unpin'),
  all('Alt+P', 'Rail: pin / unpin'),
  all('Ctrl+R', 'Rail: rename'),
  all('Ctrl+X', 'Rail: delete session'),
  all('Ctrl+Z', 'Terminal: detach'),
  all('Ctrl+C', 'Terminal: interrupt'),
  all('Ctrl+O', 'Terminal: transcript mode'),
  all('Ctrl+G', 'Composer: larger editor'),
  all('Ctrl+J', 'Composer: newline'),
  // Built-in browser view (electron/browserViewNav.js)
  mac('Meta+[', 'Browser: back'),
  mac('Meta+]', 'Browser: forward'),
  other('Alt+ArrowLeft', 'Browser: back'),
  other('Alt+ArrowRight', 'Browser: forward'),
  all('F5', 'Browser: reload'),
  // Terminal off macOS: Ctrl+D ends input (EOF); Orkumo leaves Ctrl chords to a focused terminal
  other('Ctrl+D', 'Terminal: end of input (inside a terminal only)', 'focus'),
  // VS Code in the Web-IDE, while its editor has the focus
  mac('Meta+D', 'VS Code: add next occurrence (inside the editor)', 'focus'),
  other('Ctrl+D', 'VS Code: add next occurrence (inside the editor)', 'focus'),
  mac('Meta+Shift+D', 'VS Code: Run and Debug (inside the editor)', 'focus'),
  other('Ctrl+Shift+D', 'VS Code: Run and Debug (inside the editor)', 'focus'),
  mac('Meta+T', 'VS Code: go to symbol in workspace (inside the editor)', 'focus'),
  other('Ctrl+T', 'VS Code: go to symbol in workspace (inside the editor)', 'focus'),
];

const KEY_NAMES: Record<string, string> = { ' ': 'Space', '+': '=' };

/** `Ctrl+Alt+Shift+Meta+Key` as `useKeyboardShortcuts` matches it on the platform */
export function chordOf(shortcut: KeyboardShortcut, isMac: boolean): string {
  const m = shortcut.modifiers ?? {};
  const ctrl = !!m.ctrl || (!isMac && !!m.meta);
  const meta = isMac && !!m.meta;
  const raw = KEY_NAMES[shortcut.key] ?? shortcut.key;
  const key = raw.length === 1 ? raw.toUpperCase() : raw;
  return [ctrl && 'Ctrl', meta && 'Meta', m.alt && 'Alt', m.shift && 'Shift', key]
    .filter(Boolean)
    .join('+');
}

/** Canonical order of a reserved chord string (Ctrl, Meta, Alt, Shift, key) */
function normalise(chord: string): string {
  const parts = chord.split('+');
  const key = parts.pop() ?? '';
  const order = ['Ctrl', 'Meta', 'Alt', 'Shift'];
  return [
    ...order.filter((o) => parts.includes(o)),
    key.length === 1 ? key.toUpperCase() : key,
  ].join('+');
}

export interface ShortcutConflict {
  owner: string;
  /** Only while an embedded editor or a terminal has the focus: informational */
  scope?: 'focus';
}

/**
 * What `shortcut` would collide with if bound to `id`: reserved keys of the platform and the
 * other configurable shortcuts. Plain keys (no modifier) only fire outside text fields and are
 * checked against the configurable ones only.
 */
export function shortcutConflicts(
  id: keyof KeyboardShortcuts,
  shortcut: KeyboardShortcut,
  all: Partial<KeyboardShortcuts>,
  isMac: boolean
): ShortcutConflict[] {
  const chord = chordOf(shortcut, isMac);
  const platform = isMac ? 'mac' : 'other';
  const reserved = RESERVED_CHORDS.filter(
    (r) =>
      r.action !== id &&
      (r.platform === 'all' || r.platform === platform) &&
      normalise(r.chord) === chord
  ).map((r) => ({ owner: r.owner, scope: r.scope }));
  const configured = (Object.entries(all) as [keyof KeyboardShortcuts, KeyboardShortcut][])
    .filter(([other, s]) => other !== id && s && chordOf(s, isMac) === chord)
    .map(([, s]) => ({ owner: s.description }));
  return [...reserved, ...configured];
}

/** Conflicts that block a binding (everything but focus-scoped editor/terminal keys) */
export const blockingConflicts = (conflicts: ShortcutConflict[]) =>
  conflicts.filter((c) => c.scope !== 'focus');
