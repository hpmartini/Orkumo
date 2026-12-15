import { describe, it, expect } from 'vitest';
import { windowOpenTarget } from '../electron/browserViewNav.js';
import { windowOpenRoute } from '../electron/validation.js';

const open = (url, disposition) => windowOpenTarget({ url, disposition }, windowOpenRoute);

describe('windowOpenTarget in the embedded browser view', () => {
  it('sends Cmd/Ctrl+click and middle click (background-tab) to the system browser', () => {
    expect(open('https://example.com/', 'background-tab')).toBe('system');
  });

  it('keeps a plain target=_blank click in the view (E-49 unchanged)', () => {
    expect(open('https://example.com/', 'foreground-tab')).toBe('view');
    expect(open('https://example.com/', 'other')).toBe('view');
  });

  it('keeps sized window.open popups as popups', () => {
    expect(open('https://example.com/', 'new-window')).toBe('popup');
  });

  it('blocks non-http urls whatever the gesture', () => {
    expect(open('file:///etc/passwd', 'background-tab')).toBeNull();
    expect(open('javascript:alert(1)', 'foreground-tab')).toBeNull();
  });
});
