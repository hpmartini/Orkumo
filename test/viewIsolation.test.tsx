import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ViewBoundary } from '../components/ViewBoundary';
import { ModuleMode } from '../components/ModuleMount';

// A-164, AC-5: an error in one view or module stops that one only.
vi.mock('/api/modules/ticker/ui.js', () => import('./fixtures/absturz/ticker/ui.js'));
vi.mock('/api/modules/ticker/ui.js?retry=1', () => import('./fixtures/absturz/ticker/ui.js'));
vi.mock('/api/modules/ruhig/ui.js', () => import('./fixtures/absturz/ruhig/ui.js'));
vi.mock('../hooks/useModules', async (orig) => ({
  ...(await orig<object>()),
  isModuleLoaded: () => true,
}));

let broken = false;
const Part = () => {
  if (broken) throw new Error('board data has no columns');
  return <p>board content</p>;
};
beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => {
  broken = false;
  vi.restoreAllMocks();
});

describe('view isolation', () => {
  const views = () => (
    <>
      <ViewBoundary name="Board">
        <Part />
      </ViewBoundary>
      <ViewBoundary name="Agents">
        <input aria-label="draft" />
      </ViewBoundary>
    </>
  );

  it('a view that throws names itself and its reason; its neighbour keeps its input; it opens again', () => {
    const { rerender } = render(views());
    const draft = screen.getByLabelText<HTMLInputElement>('draft');
    fireEvent.change(draft, { target: { value: 'half a sentence' } });
    broken = true;
    rerender(views());
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Board stopped because of an error');
    expect(alert.textContent).toContain('board data has no columns');
    expect(screen.getByLabelText('draft')).toBe(draft);
    expect(draft.value).toBe('half a sentence');
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'Open again' }));
    expect(screen.getByText('board content')).toBeTruthy();
  });

  it('a module view that dies in its own code says so and loads again; the other module stays', async () => {
    render(
      <MemoryRouter>
        <ModuleMode id="ticker" active />
        <ModuleMode id="ruhig" active={false} />
      </MemoryRouter>
    );
    await screen.findByText('ruhig läuft');
    fireEvent.click(await screen.findByRole('button', { name: 'Crash' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('ticker view failed');
    expect(screen.getByText('ruhig läuft')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Load again' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Crash' })).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
