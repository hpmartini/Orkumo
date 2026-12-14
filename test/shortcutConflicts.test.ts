import { describe, it, expect } from 'vitest';
import { DEFAULT_KEYBOARD_SHORTCUTS, type KeyboardShortcuts } from '../types';
import { blockingConflicts, chordOf, shortcutConflicts } from '../utils/shortcutConflicts';
import { withDefaultShortcuts } from '../hooks/useKeyboardShortcuts';

const ids = Object.keys(DEFAULT_KEYBOARD_SHORTCUTS) as (keyof KeyboardShortcuts)[];

describe('shortcut conflicts (AC-4)', () => {
  it('no default takes an existing key on macOS', () => {
    for (const id of ids) {
      const found = blockingConflicts(
        shortcutConflicts(id, DEFAULT_KEYBOARD_SHORTCUTS[id], DEFAULT_KEYBOARD_SHORTCUTS, true)
      );
      expect(found, id).toEqual([]);
    }
  });

  it('lists the editor-scoped keys Cmd+D / Cmd+Shift+D / Cmd+T share with VS Code', () => {
    const d = shortcutConflicts(
      'splitRight',
      DEFAULT_KEYBOARD_SHORTCUTS.splitRight,
      DEFAULT_KEYBOARD_SHORTCUTS,
      true
    );
    expect(d.map((c) => c.owner)).toEqual(['VS Code: add next occurrence (inside the editor)']);
    expect(d.every((c) => c.scope === 'focus')).toBe(true);
  });

  it('refuses a binding that an app shortcut already owns', () => {
    const palette = { key: 'p', modifiers: { meta: true }, description: 'x' };
    expect(
      blockingConflicts(
        shortcutConflicts('splitRight', palette, DEFAULT_KEYBOARD_SHORTCUTS, true)
      ).map((c) => c.owner)
    ).toEqual(['Command palette']);
  });

  it('refuses a binding another configurable shortcut has', () => {
    const taken = { ...DEFAULT_KEYBOARD_SHORTCUTS.splitRight, description: 'x' };
    expect(
      blockingConflicts(
        shortcutConflicts('newBrowserTab', taken, DEFAULT_KEYBOARD_SHORTCUTS, true)
      ).map((c) => c.owner)
    ).toEqual(['Split side by side']);
  });

  it('off macOS Cmd maps to Ctrl, so Ctrl+T (rail pin) is refused there', () => {
    const cmdT = { key: 't', modifiers: { meta: true }, description: 'x' };
    expect(chordOf(cmdT, false)).toBe('Ctrl+T');
    expect(
      blockingConflicts(
        shortcutConflicts('newBrowserTab', cmdT, DEFAULT_KEYBOARD_SHORTCUTS, false)
      ).map((c) => c.owner)
    ).toContain('Rail: pin / unpin');
  });

  it('Cmd+W closes the current tab and cannot be given to another action (I-06)', () => {
    expect(chordOf(DEFAULT_KEYBOARD_SHORTCUTS.closeTab, true)).toBe('Meta+W');
    const cmdW = { key: 'w', modifiers: { meta: true }, description: 'x' };
    expect(
      blockingConflicts(
        shortcutConflicts('newBrowserTab', cmdW, DEFAULT_KEYBOARD_SHORTCUTS, true)
      ).map((c) => c.owner)
    ).toContain('Close current tab');
  });

  it('the BTW tab opens with Cmd+Shift+B / Ctrl+Shift+B, a key nothing else owns (I-07)', () => {
    expect(chordOf(DEFAULT_KEYBOARD_SHORTCUTS.openBtw, true)).toBe('Meta+Shift+B');
    expect(chordOf(DEFAULT_KEYBOARD_SHORTCUTS.openBtw, false)).toBe('Ctrl+Shift+B');
    for (const isMac of [true, false])
      expect(
        shortcutConflicts(
          'openBtw',
          DEFAULT_KEYBOARD_SHORTCUTS.openBtw,
          DEFAULT_KEYBOARD_SHORTCUTS,
          isMac
        )
      ).toEqual([]);
  });

  it('a split key differs from the plain dashboard key d', () => {
    expect(chordOf(DEFAULT_KEYBOARD_SHORTCUTS.splitRight, true)).toBe('Meta+D');
    expect(chordOf(DEFAULT_KEYBOARD_SHORTCUTS.goToDashboardAlt, true)).toBe('D');
    expect(chordOf(DEFAULT_KEYBOARD_SHORTCUTS.splitDown, true)).toBe('Meta+Shift+D');
  });

  it('no default takes an existing key off macOS either (Cmd = Ctrl there)', () => {
    const otherDefaults = {
      ...DEFAULT_KEYBOARD_SHORTCUTS,
      newBrowserTab: {
        key: 't',
        modifiers: { meta: true, shift: true },
        description: 'New browser tab',
      },
    };
    for (const id of ids) {
      const found = blockingConflicts(
        shortcutConflicts(id, otherDefaults[id], otherDefaults, false)
      );
      expect(found, id).toEqual([]);
    }
  });

  it('the macOS browser-tab default Cmd+T is free on macOS', () => {
    const cmdT = { key: 't', modifiers: { meta: true }, description: 'New browser tab' };
    expect(
      blockingConflicts(shortcutConflicts('newBrowserTab', cmdT, DEFAULT_KEYBOARD_SHORTCUTS, true))
    ).toEqual([]);
  });

  it('global search (Cmd+K) and rail filter (Cmd+Shift+F) both stay reserved and distinct', () => {
    const labelOf = (key: string, shift: boolean) =>
      shortcutConflicts(
        'newBrowserTab',
        { key, modifiers: { meta: true, shift }, description: 'probe' },
        DEFAULT_KEYBOARD_SHORTCUTS,
        true
      ).map((c) => c.owner);
    expect(labelOf('k', false)).toContain('Global search');
    expect(labelOf('f', true)).toContain('Rail: search agents, PRs and issues');
  });
});

describe('settings saved before the split shortcuts (AC-3)', () => {
  it('get the new actions by default and lose removed ones', () => {
    const old = {
      goToDashboard: { key: 'g', description: 'Go to dashboard' },
      toggleSidebar: { key: 'b', modifiers: { meta: true }, description: 'removed in #119' },
    } as unknown as KeyboardShortcuts;
    const merged = withDefaultShortcuts(old);
    expect(merged.goToDashboard.key).toBe('g');
    expect(merged.splitRight).toEqual(DEFAULT_KEYBOARD_SHORTCUTS.splitRight);
    expect(merged.newBrowserTab).toEqual(DEFAULT_KEYBOARD_SHORTCUTS.newBrowserTab);
    expect(Object.keys(merged)).not.toContain('toggleSidebar');
  });
});
