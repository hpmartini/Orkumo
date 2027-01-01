/* global DOMException */
import { afterEach, expect, it, vi } from 'vitest';
import { request } from '../services/boardApi';

afterEach(() => vi.unstubAllGlobals());

it('names the server that does not answer instead of "Failed to fetch"', async () => {
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
  await expect(request('/board')).rejects.toThrow('the Orkumo server does not answer');
});

it('leaves an aborted request alone', async () => {
  const aborted = new DOMException('stopped', 'AbortError');
  vi.stubGlobal('fetch', () => Promise.reject(aborted));
  await expect(request('/board')).rejects.toBe(aborted);
});
