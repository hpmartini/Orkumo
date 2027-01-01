import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AdminPanel } from '../components/AdminPanel';

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: false, status: 503, json: async () => ({ error: 'down' }) }))
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('settings by keyboard (A-164)', () => {
  it('takes the focus and closes with Escape', async () => {
    const onClose = vi.fn();
    render(
      <MemoryRouter>
        <AdminPanel isOpen onClose={onClose} onConfigChange={() => {}} />
      </MemoryRouter>
    );
    const dialog = screen.getByRole('dialog', { name: 'Admin Panel' });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
