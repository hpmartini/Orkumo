import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CommandPaletteProvider, isMac } from '../components/CommandPalette/CommandPaletteProvider';

const paletteChord = { key: 'p', metaKey: isMac, ctrlKey: !isMac };

describe('palette shortcut', () => {
  it('opens the palette from a plain field', () => {
    render(
      <CommandPaletteProvider>
        <input aria-label="field" />
      </CommandPaletteProvider>
    );
    fireEvent.keyDown(screen.getByLabelText('field'), paletteChord);
    expect(screen.getByPlaceholderText(/Search commands/)).toBeTruthy();
  });

  it('leaves the chord to a shortcut recorder, which must see it to refuse it (AC-4)', () => {
    const recorded = vi.fn();
    render(
      <CommandPaletteProvider>
        <input aria-label="recorder" data-shortcut-recorder="splitRight" onKeyDown={recorded} />
      </CommandPaletteProvider>
    );
    fireEvent.keyDown(screen.getByLabelText('recorder'), paletteChord);
    expect(screen.queryByPlaceholderText(/Search commands/)).toBeNull();
    expect(recorded).toHaveBeenCalledTimes(1);
  });
});
