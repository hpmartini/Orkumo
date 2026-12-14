import { describe, it, expect, vi, afterEach } from 'vitest';
import { subscribeToChat } from '../services/agentsApi';

// http://<tailnet ip> is no secure context: crypto.randomUUID is missing there, getRandomValues is not
afterEach(() => vi.unstubAllGlobals());

describe('subscribeToChat on an insecure origin', () => {
  it('opens the stream without crypto.randomUUID', () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'EventSource',
      class {
        onmessage = null;
        onerror = null;
        constructor(url: string) {
          urls.push(url);
        }
        addEventListener() {}
        close() {}
      }
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 204 }))
    );
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', {
      getRandomValues: <T extends ArrayBufferView>(a: T) => real.getRandomValues(a),
    });
    const off = subscribeToChat('33333333-3333-4333-8333-333333333333', {
      onOpen: vi.fn(),
      onEvent: vi.fn(),
      onGone: vi.fn(),
      onClose: vi.fn(),
    });
    expect(urls).toHaveLength(1);
    expect(new URL(urls[0], 'http://x').searchParams.get('client')).toMatch(/^[0-9a-f-]{36}$/);
    off();
  });
});
