// Kopfbereich AC-3: the context tabs never scroll or cover the title bar's buttons; the tabs that
// do not fit leave for a "+N" menu (Priority+), the active one stays named in the bar
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ContextTabs, overflowingTabs } from '../components/ContextTabs';

describe('overflowingTabs', () => {
  it('lists the tabs whose right edge passes the strip, in order', () => {
    const tabs = [
      { id: 'a', right: 100 },
      { id: 'b', right: 200 },
      { id: 'c', right: 300 },
    ];
    expect(overflowingTabs(tabs, 300)).toEqual([]);
    expect(overflowingTabs(tabs, 250)).toEqual(['c']);
    expect(overflowingTabs(tabs, 50)).toEqual(['a', 'b', 'c']);
  });
});

const ctx = (id: string) => ({ id, name: `Context ${id}`, appIds: null, boardFilter: [] });

/** jsdom lays nothing out: every tab is 100 px wide, the strip 250 px */
function layout() {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100);
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    const tabs = [...(this.parentElement?.querySelectorAll('[data-context-tab]') ?? [])];
    return Math.max(0, tabs.indexOf(this)) * 100;
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(250);
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ContextTabs', () => {
  const onEdit = vi.fn();
  const onReorder = vi.fn();
  const show = (activeId: string) => {
    const onSelect = vi.fn();
    render(
      <ContextTabs
        contexts={['a', 'b', 'c', 'd'].map(ctx)}
        activeId={activeId}
        onSelect={onSelect}
        onReorder={onReorder}
        onEdit={onEdit}
        onCreate={vi.fn()}
        apps={[]}
        projectDirs={[]}
      />
    );
    return onSelect;
  };

  it('moves the tabs that do not fit into the "+N" menu, nothing scrolls', () => {
    layout();
    const onSelect = show('a');
    const more = screen.getByRole('button', { name: '2 more contexts' });
    expect(screen.getByRole('tablist', { name: 'Contexts' })).toHaveClass('overflow-hidden');
    fireEvent.click(more);
    const menu = screen.getByRole('menu', { name: 'More contexts' });
    const items = within(menu).getAllByRole('menuitemradio');
    expect(items.map((i) => i.textContent)).toEqual(['Context c', 'Context d']);
    fireEvent.click(items[1]);
    expect(onSelect).toHaveBeenCalledWith('d');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('keeps edit and a new place for a context in the menu; Escape stays in the menu', () => {
    layout();
    show('a');
    const outside = vi.fn();
    document.addEventListener('keydown', outside);
    fireEvent.click(screen.getByRole('button', { name: '2 more contexts' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit context Context c' }));
    expect(onEdit).toHaveBeenCalledWith('c');
    fireEvent.click(screen.getByRole('button', { name: '2 more contexts' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move context Context d to the front' }));
    expect(onReorder).toHaveBeenCalledWith(['d', 'a', 'b', 'c']);
    fireEvent.click(screen.getByRole('button', { name: '2 more contexts' }));
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(outside).not.toHaveBeenCalled();
    document.removeEventListener('keydown', outside);
  });

  it('names the active context on the button when its tab had to leave', () => {
    layout();
    show('d');
    expect(
      screen.getByRole('button', { name: '2 more contexts, active: Context d' })
    ).toHaveTextContent('Context d');
  });

  it('shows no menu when every tab fits', () => {
    show('a'); // no layout: jsdom measures 0, nothing passes the strip
    expect(screen.queryByRole('button', { name: /more contexts/ })).toBeNull();
  });
});
