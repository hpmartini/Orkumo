import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const fetchAgentMap = vi.fn();
vi.mock('../services/api', () => ({ fetchAgentMap: () => fetchAgentMap() }));
vi.mock('@hpmartini/agents-ui/hooks/useAgentSessions', () => ({
  useAgentSessions: () => ({ sessions: [] }),
}));

const { useAgentMap } = await import('../components/AgentMap/useAgentMap');

describe('useAgentMap', () => {
  it('a slow failing request (retries) is not dropped by the next poll: the error shows', async () => {
    vi.useFakeTimers();
    // like fetchWithRetry on a 5xx: rejects only after its backoff (7 s), longer than the 5 s poll
    fetchAgentMap.mockImplementation(
      () =>
        new Promise((_, reject) => setTimeout(() => reject(new Error('Server error: 500')), 7_000))
    );
    const { result } = renderHook(() => useAgentMap(true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7_500);
    });
    expect(result.current.error).toBe('Server error: 500');
    expect(fetchAgentMap).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
