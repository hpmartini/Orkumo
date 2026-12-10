import { useCallback, useEffect, useRef, useState } from 'react';
import { pollWhileVisible } from '@hpmartini/agents-ui/utils/visiblePoll';
import { useAgentSessions } from '@hpmartini/agents-ui/hooks/useAgentSessions';
import { fetchAgentMap } from '../../services/api';
import type { AgentMap } from './types';

// Postfach messages and `mw start` workers have no event of their own: poll; session changes refetch at once
const REFRESH_MS = 5_000;

/** The agent map while `active`: refetched on every session update of the shared agents stream and every 5 s */
export function useAgentMap(active: boolean) {
  const [data, setData] = useState<AgentMap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);
  const inFlight = useRef(false);
  const queued = useRef(false);
  // shares the agents SSE of the window (no own EventSource: 6 connections per host)
  const { sessions } = useAgentSessions({ active });

  // `queue`: a session change during a running request loads once more afterwards (a poll just waits for the next tick)
  const refresh = useCallback(async function load(queue = false): Promise<void> {
    // one request at a time: fetchWithRetry backs off up to 7 s on a 5xx, a newer poll would drop it and hide the error
    if (inFlight.current) {
      if (queue) queued.current = true;
      return;
    }
    inFlight.current = true;
    const id = ++requestId.current;
    try {
      const res = await fetchAgentMap();
      if (id !== requestId.current) return;
      setData(res);
      setError(null);
    } catch (err) {
      if (id !== requestId.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      inFlight.current = false;
      if (queued.current) {
        queued.current = false;
        void load();
      }
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    const ids = requestId; // a counter, not a DOM ref: bumping it drops the answer of a request still running
    const stop = pollWhileVisible(() => refresh(), REFRESH_MS);
    return () => {
      stop();
      ids.current++;
    };
  }, [active, refresh]);

  useEffect(() => {
    if (active && sessions.length) void refresh(true);
  }, [active, sessions, refresh]);

  return { data, error, refresh };
}
