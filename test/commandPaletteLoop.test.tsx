import { act, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import {
  CommandPaletteProvider,
  useCommandPalette,
  useRegisterCommands,
} from '../components/CommandPalette';
import { GlobalSearchProvider } from '../components/GlobalSearch/GlobalSearchProvider';

describe('command registration', () => {
  it('does not render the registering component again (#420)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let renders = 0;
    // Same shape as AppContent: a new command list per render, and a reader of the palette
    const App = () => {
      // Bounded, so that a loop fails the test instead of hanging it
      if (++renders > 200) throw new Error('render loop');
      useRegisterCommands('app', [
        { id: 'app.x', title: 'X', group: 'Navigate', scope: 'command', run: () => {} },
      ]);
      useCommandPalette();
      return null;
    };
    try {
      render(
        <MemoryRouter>
          <CommandPaletteProvider>
            <GlobalSearchProvider>
              <App />
            </GlobalSearchProvider>
          </CommandPaletteProvider>
        </MemoryRouter>
      );
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    } catch {
      // The count below reports it
    }
    errors.mockRestore();
    expect(renders).toBeLessThan(5);
  });
});
