import { API_BASE_URL } from '../utils/apiConfig';

/** Where a hit leads; `kind: 'session'` with an `attachId` is a live pane in Agents */
export interface SearchRef {
  kind: string;
  harness?: string;
  sessionId?: string | null;
  attachId?: string | null;
  cwd?: string | null;
  entry?: string;
  name?: string;
}

export interface SearchHit {
  id: string;
  source: string;
  title: string;
  /** Matched character positions in `title`, for highlighting */
  titleHits: number[];
  context: string;
  snippet: string;
  preview: string;
  ts: number | null;
  ref: SearchRef;
  score: number;
}

export interface SearchSource {
  id: string;
  label: string;
  docs: number;
}

export interface SearchResponse {
  hits: SearchHit[];
  sources: SearchSource[];
  tookMs: number;
  docs: number;
}

/** GET /api/search: read-only, server-side ranked; `sources` empty means all */
export async function searchEverywhere(
  q: string,
  sources: string[],
  signal?: AbortSignal
): Promise<SearchResponse> {
  const params = new URLSearchParams({ q });
  if (sources.length) params.set('sources', sources.join(','));
  const res = await fetch(`${API_BASE_URL}/search?${params}`, { signal });
  const body = (await res.json().catch(() => ({}))) as Partial<SearchResponse> & {
    error?: string;
  };
  if (!res.ok) throw new Error(body.error || `server responded ${res.status}`);
  return {
    hits: body.hits ?? [],
    sources: body.sources ?? [],
    tookMs: body.tookMs ?? 0,
    docs: body.docs ?? 0,
  };
}
