import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../components/ModuleMount', () => ({ ModuleMode: () => <div>cockpit module</div> }));

import { CockpitPanel } from '../components/CockpitPanel';

let observers: { cb: () => void; seen: Set<HTMLElement> }[] = [];
let railWidth = 340;

function setViewport(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
}

function renderPanel() {
  return render(
    <div>
      <div data-focus-zone="rail" />
      <CockpitPanel open onClose={() => {}} />
    </div>
  );
}

const panelWidth = () =>
  parseInt(screen.getByRole('complementary', { name: 'Cockpit panel' }).style.width, 10);
/** What the column beside rail and panel has left; the activity bar takes 48px */
const paneWidth = (viewport: number) => viewport - 48 - railWidth - panelWidth();

describe('CockpitPanel width', () => {
  beforeEach(() => {
    observers = [];
    railWidth = 340;
    localStorage.clear();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private entry: { cb: () => void; seen: Set<HTMLElement> };
        constructor(cb: () => void) {
          this.entry = { cb, seen: new Set() };
          observers.push(this.entry);
        }
        observe(el: HTMLElement) {
          this.entry.seen.add(el);
        }
        unobserve(el: HTMLElement) {
          this.entry.seen.delete(el);
        }
        disconnect() {
          this.entry.seen.clear();
        }
      }
    );
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
      this: HTMLElement
    ) {
      return this.dataset.focusZone === 'rail' ? railWidth : 0;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setViewport(1024);
  });

  it('leaves the chat 590px on a 1512px window, however wide it was dragged', () => {
    localStorage.setItem('orkumo.cockpit.width', '1100');
    setViewport(1512);
    renderPanel();
    expect(paneWidth(1512)).toBeGreaterThanOrEqual(590);
    expect(panelWidth()).toBeGreaterThanOrEqual(520);
  });

  it('takes the room of a collapsed rail and gives it back', () => {
    localStorage.setItem('orkumo.cockpit.width', '1100');
    setViewport(1512);
    renderPanel();
    const beside = panelWidth();
    railWidth = 0;
    act(() => observers.filter((o) => o.seen.size > 0).forEach((o) => o.cb()));
    expect(panelWidth()).toBe(beside + 340);
    railWidth = 340;
    act(() => observers.filter((o) => o.seen.size > 0).forEach((o) => o.cb()));
    expect(panelWidth()).toBe(beside);
  });

  it('keeps the width the user chose for a larger window', () => {
    localStorage.setItem('orkumo.cockpit.width', '1000');
    setViewport(1512);
    renderPanel();
    expect(panelWidth()).toBeLessThan(1000);
    setViewport(2560);
    act(() => void window.dispatchEvent(new Event('resize')));
    expect(panelWidth()).toBe(1000);
  });

  it('stays readable on a window too small for both', () => {
    setViewport(1100);
    renderPanel();
    expect(panelWidth()).toBe(360);
  });
});
