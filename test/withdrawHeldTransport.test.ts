import { describe, it, expect, vi, afterEach } from 'vitest';
import { orkumoTransport } from '../services/agentsTransport';

afterEach(() => vi.unstubAllGlobals());

const answer = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe('orkumoTransport.messaging.withdrawHeld', () => {
  it('sends DELETE for the message id, without a `by`', async () => {
    const fetchMock = answer(200, { ok: true, state: 'withdrawn' });
    vi.stubGlobal('fetch', fetchMock);
    const result = await orkumoTransport.messaging?.withdrawHeld?.('m 1');
    expect(result).toEqual({ ok: true, state: 'withdrawn' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/agents\/delivery-queue\/m%201$/);
    expect(init.method).toBe('DELETE');
    expect(init.body).toBeUndefined();
  });

  it('turns a refusal into { ok: false, state }', async () => {
    vi.stubGlobal('fetch', answer(409, { ok: false, state: 'in-flight', error: 'Not withdrawn' }));
    expect(await orkumoTransport.messaging?.withdrawHeld?.('m1')).toEqual({
      ok: false,
      state: 'in-flight',
    });
  });

  it('rejects on a server error', async () => {
    vi.stubGlobal('fetch', answer(500, { error: 'boom' }));
    await expect(orkumoTransport.messaging?.withdrawHeld?.('m1')).rejects.toThrow('boom');
  });
});
