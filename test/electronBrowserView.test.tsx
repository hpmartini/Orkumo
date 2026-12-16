import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, waitFor, act, fireEvent } from '@testing-library/react';
import { ElectronBrowserView } from '../components/CodingView/ElectronBrowserView';

const ok = () => Promise.resolve({ success: true });

afterEach(() => {
  (window as unknown as { electronAPI?: unknown }).electronAPI = undefined;
});

describe('ElectronBrowserView', () => {
  it('a url change navigates the existing view instead of rebuilding it (#157)', async () => {
    const api = {
      create: vi.fn(ok),
      navigate: vi.fn(ok),
      destroy: vi.fn(ok),
      resize: vi.fn(ok),
      openDevTools: vi.fn(ok),
      closeDevTools: vi.fn(ok),
    };
    (window as unknown as { electronAPI: unknown }).electronAPI = { browserView: api };
    // jsdom has no layout; bounds need a non-empty rect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      width: 800,
      height: 600,
      top: 0,
      left: 0,
      right: 800,
      bottom: 600,
      toJSON: () => ({}),
    } as never);

    const { rerender, unmount } = render(<ElectronBrowserView url="https://a.test/1" appId="" />);
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));

    rerender(<ElectronBrowserView url="https://a.test/2" appId="" />);
    await waitFor(() =>
      expect(api.navigate).toHaveBeenLastCalledWith(expect.any(String), 'https://a.test/2')
    );
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(api.destroy).not.toHaveBeenCalled();

    unmount();
    expect(api.destroy).toHaveBeenCalledTimes(1);
  });

  it('collapses the native view while a modal is open (#140)', async () => {
    const api = {
      create: vi.fn(ok),
      navigate: vi.fn(ok),
      destroy: vi.fn(ok),
      resize: vi.fn(ok),
    };
    (window as unknown as { electronAPI: unknown }).electronAPI = { browserView: api };
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 10,
      y: 20,
      width: 800,
      height: 600,
    } as never);
    const { unmount } = render(<ElectronBrowserView url="https://a.test/" appId="" />);
    await waitFor(() => expect(api.resize).toHaveBeenCalled());
    const open = { x: 10, y: 20, width: 800, height: 600 };
    expect(api.resize).toHaveBeenLastCalledWith(expect.any(String), open);

    const modal = document.createElement('div');
    modal.setAttribute('aria-modal', 'true');
    document.body.appendChild(modal);
    await waitFor(() =>
      expect(api.resize).toHaveBeenLastCalledWith(expect.any(String), {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
      })
    );
    modal.remove();
    await waitFor(() => expect(api.resize).toHaveBeenLastCalledWith(expect.any(String), open));
    unmount();
  });
});

describe('ElectronBrowserView bounds while main builds the view', () => {
  const rectAt = (y: number, height: number) =>
    vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ x: 10, y, width: 800, height } as never);

  // Like main: a resize before create (or after destroy) finds no view and is lost
  const setup = (slow: 'destroy' | 'create') => {
    let bounds: unknown = null;
    let finish = () => {};
    const gate = new Promise<void>((resolve) => (finish = resolve));
    const api = {
      destroy: vi.fn(async () => {
        if (slow === 'destroy') await gate;
        return { success: true };
      }),
      create: vi.fn(async (_id: string, b: unknown) => {
        if (slow === 'create') await gate;
        bounds = b;
        return { success: true };
      }),
      resize: vi.fn(async (_id: string, b: unknown) => {
        if (bounds) bounds = b;
        return { success: !!bounds };
      }),
      navigate: vi.fn(ok),
    };
    (window as unknown as { electronAPI: unknown }).electronAPI = { browserView: api };
    return { api, finish, shown: () => bounds };
  };

  it.each(['destroy', 'create'] as const)(
    'follows a layout change during a slow %s',
    async (slow) => {
      rectAt(154, 745);
      const { api, finish, shown } = setup(slow);
      const view = render(
        <ElectronBrowserView url="https://a.test/" appId="" viewKey={`layout-${slow}`} />
      );
      await waitFor(() => expect(api[slow]).toHaveBeenCalled());
      rectAt(118, 781);
      act(() => void window.dispatchEvent(new Event('resize')));
      finish();
      await waitFor(() => expect(api.navigate).toHaveBeenCalled());
      expect(shown()).toEqual({ x: 10, y: 118, width: 800, height: 781 });
      view.unmount();
    }
  );

  it.each(['destroy', 'create'] as const)(
    'stays collapsed under a modal opened during a slow %s',
    async (slow) => {
      rectAt(118, 781);
      const { api, finish, shown } = setup(slow);
      const view = render(
        <ElectronBrowserView url="https://a.test/" appId="" viewKey={`modal-${slow}`} />
      );
      await waitFor(() => expect(api[slow]).toHaveBeenCalled());
      const modal = document.createElement('div');
      modal.setAttribute('aria-modal', 'true');
      document.body.appendChild(modal);
      await act(async () => {});
      finish();
      await waitFor(() => expect(api.navigate).toHaveBeenCalled());
      expect(shown()).toEqual({ x: 0, y: 0, width: 0, height: 0 });
      modal.remove();
      view.unmount();
    }
  );
});

type NavState = { viewId: string; url: string; canGoBack: boolean; canGoForward: boolean };

describe('ElectronBrowserView navigation (#182)', () => {
  const setup = () => {
    let emit: (s: NavState) => void = () => {};
    const api = {
      create: vi.fn(ok),
      navigate: vi.fn(ok),
      destroy: vi.fn(ok),
      resize: vi.fn(ok),
      go: vi.fn(ok),
      onNavigate: vi.fn((cb: (s: NavState) => void) => {
        emit = cb;
        return () => {};
      }),
    };
    (window as unknown as { electronAPI: unknown }).electronAPI = { browserView: api };
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      width: 800,
      height: 600,
    } as never);
    return { api, emit: (s: NavState) => emit(s) };
  };

  it('back/forward are disabled without history and follow navigation events', async () => {
    const { api, emit } = setup();
    const { getByLabelText, getByDisplayValue, unmount } = render(
      <ElectronBrowserView url="https://a.test/1" appId="nav" />
    );
    await waitFor(() => expect(api.create).toHaveBeenCalled());
    const back = getByLabelText('Back') as HTMLButtonElement;
    const forward = getByLabelText('Forward') as HTMLButtonElement;
    expect(back.disabled).toBe(true);
    expect(forward.disabled).toBe(true);

    const viewId = api.create.mock.calls[0][0];
    act(() =>
      emit({ viewId: 'other', url: 'https://x.test/', canGoBack: true, canGoForward: true })
    );
    expect(back.disabled).toBe(true);

    act(() => emit({ viewId, url: 'https://a.test/2', canGoBack: true, canGoForward: false }));
    expect(getByDisplayValue('https://a.test/2')).toBeTruthy();
    expect(back.disabled).toBe(false);
    expect(forward.disabled).toBe(true);

    fireEvent.click(back);
    expect(api.go).toHaveBeenCalledWith(viewId, 'back');
    act(() => emit({ viewId, url: 'https://a.test/1', canGoBack: false, canGoForward: true }));
    fireEvent.click(forward);
    expect(api.go).toHaveBeenLastCalledWith(viewId, 'forward');
    unmount();
  });

  it('the close button shows an X icon and hides the pane', async () => {
    const { api } = setup();
    const onHide = vi.fn();
    const { getByLabelText, unmount } = render(
      <ElectronBrowserView url="https://a.test/" appId="close" onHide={onHide} />
    );
    await waitFor(() => expect(api.create).toHaveBeenCalled());
    const close = getByLabelText('Hide browser preview');
    expect(close.querySelector('svg')?.getAttribute('class')).toContain('lucide-x');
    expect(close.querySelector('.lucide-external-link')).toBeNull();
    fireEvent.click(close);
    expect(onHide).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('stays visible inside the modal that shows it, collapses under a second modal (MAPLE#497)', async () => {
    const api = {
      create: vi.fn(ok),
      navigate: vi.fn(ok),
      destroy: vi.fn(ok),
      resize: vi.fn(ok),
    };
    (window as unknown as { electronAPI: unknown }).electronAPI = { browserView: api };
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 10,
      y: 20,
      width: 800,
      height: 600,
    } as never);
    const { unmount } = render(
      <div aria-modal="true">
        <ElectronBrowserView url="https://a.test/" appId="" />
      </div>
    );
    const open = { x: 10, y: 20, width: 800, height: 600 };
    await waitFor(() => expect(api.resize).toHaveBeenLastCalledWith(expect.any(String), open));

    const second = document.createElement('div');
    second.setAttribute('aria-modal', 'true');
    document.body.appendChild(second);
    await waitFor(() =>
      expect(api.resize).toHaveBeenLastCalledWith(expect.any(String), {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
      })
    );
    second.remove();
    await waitFor(() => expect(api.resize).toHaveBeenLastCalledWith(expect.any(String), open));
    unmount();
  });

  describe('pane views (viewKey)', () => {
    const exists = () => Promise.resolve({ success: false, error: 'View already exists' });
    const setup = () => {
      const api = {
        create: vi.fn(ok),
        navigate: vi.fn(ok),
        destroy: vi.fn(ok),
        resize: vi.fn(ok),
      };
      (window as unknown as { electronAPI: unknown }).electronAPI = { browserView: api };
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 0,
        y: 0,
        width: 800,
        height: 600,
        top: 0,
        left: 0,
        right: 800,
        bottom: 600,
        toJSON: () => ({}),
      } as never);
      return api;
    };

    it('a remount in the same commit (split) takes the view over without loading again', async () => {
      const api = setup();
      const first = render(<ElectronBrowserView url="https://a.test/" appId="" viewKey="k1" />);
      await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
      api.create.mockImplementation(exists);
      api.destroy.mockClear();
      api.navigate.mockClear();
      first.unmount();
      render(<ElectronBrowserView url="https://a.test/" appId="" viewKey="k1" />);
      await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
      await new Promise((r) => setTimeout(r, 1200));
      expect(api.destroy).not.toHaveBeenCalled();
      expect(api.navigate).not.toHaveBeenCalled();
    });

    it('a new pane under a used id (closed tab, reload) gets a fresh view, not the old page', async () => {
      const api = setup();
      const first = render(<ElectronBrowserView url="https://a.test/" appId="" viewKey="k2" />);
      await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
      first.unmount();
      // the user opens a new tab later, while main may still hold a view under that id
      await new Promise((r) => setTimeout(r, 300));
      api.destroy.mockClear();
      render(<ElectronBrowserView url="https://b.test/" appId="" viewKey="k2" />);
      await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
      expect(api.destroy).toHaveBeenCalledWith('browser-pane-k2');
      expect(api.destroy.mock.invocationCallOrder[0]).toBeLessThan(
        api.create.mock.invocationCallOrder[1]
      );
      await waitFor(() =>
        expect(api.navigate).toHaveBeenLastCalledWith('browser-pane-k2', 'https://b.test/')
      );
    });
  });
});
