import { describe, it, expect, vi, afterEach } from 'vitest';
import { orkumoTransport } from '../services/agentsTransport';
import { canProveOwner } from '../utils/apiConfig';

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

describe('orkumoTransport.messaging.canWithdrawHeld', () => {
  it('only the local Electron renderer (it carries the renderer secret) can prove the owner', () => {
    const local = { electron: true, paired: false, backendPrefix: '' };
    expect(canProveOwner(local)).toBe(true);
    // browser dev UI, a page served by `tailscale serve`, the iOS app: no renderer secret
    expect(canProveOwner({ ...local, electron: false })).toBe(false);
    // Electron as client of another machine's server: paired by token, not the renderer secret
    expect(canProveOwner({ ...local, paired: true })).toBe(false);
    // a relayed backend target is another instance
    expect(canProveOwner({ ...local, backendPrefix: '/backends/x' })).toBe(false);
  });

  it('the transport declares it, and is false in a plain browser context (the test run)', () => {
    expect(orkumoTransport.messaging?.canWithdrawHeld).toBe(false);
  });
});
