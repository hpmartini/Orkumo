/**
 * API client for the Agent Task Board (`/api/board/*`).
 */
import { API_BASE_URL } from '../utils/apiConfig';
import type {
  BoardData,
  BoardIssueCreate,
  BoardIssueDetails,
  BoardIssuePatch,
  BoardItem,
  BoardRepoOptions,
  BoardSettings,
  IssueComment,
  IssueSummary,
  StartResult,
  WorkflowProviderInfo,
} from '../types';

/** JSON request against the API; failures throw with the server's `error` message */
export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  }).catch((error) => {
    // "Failed to fetch" says nothing to a reader; an aborted request stays what it is
    if (!(error instanceof TypeError)) throw error;
    throw new Error('the Orkumo server does not answer', { cause: error });
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      payload && typeof payload === 'object' && 'error' in payload
        ? String((payload as { error: unknown }).error)
        : `${response.status} ${response.statusText}`;
    // Extra fields of the error body (e.g. `issue`, `item`) for callers that recover from them
    throw Object.assign(new Error(message), { details: payload ?? {} });
  }
  return payload as T;
}

/** Commits an image to the repo's `issue-assets` branch; returns a URL for issue Markdown */
export async function uploadIssueImage(repo: string, file: Blob): Promise<string> {
  const data = await request<{ url: string }>(`/board/images?repo=${encodeURIComponent(repo)}`, {
    method: 'POST',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  });
  return data.url;
}

/** JSON fields of a failed request besides `error` ({} for other errors) */
export function errorDetails(err: unknown): Record<string, unknown> {
  const details = (err as { details?: unknown })?.details;
  return details && typeof details === 'object' ? (details as Record<string, unknown>) : {};
}

/** refresh=true bypasses the server's in-memory cache (manual refresh). */
export function fetchBoard(refresh = false): Promise<BoardData> {
  return request<BoardData>(`/board/items${refresh ? '?refresh=1' : ''}`);
}

export function setBoardItemStatus(
  itemId: string,
  optionId: string
): Promise<{ itemId: string; statusOptionId: string }> {
  return request(`/board/items/${encodeURIComponent(itemId)}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ optionId }),
  });
}

export function fetchRepoOptions(repo: string): Promise<BoardRepoOptions> {
  return request<BoardRepoOptions>(`/board/repo-options?repo=${encodeURIComponent(repo)}`);
}

export function fetchIssueDetails(issueId: string): Promise<BoardIssueDetails> {
  return request<BoardIssueDetails>(`/board/issues/${encodeURIComponent(issueId)}`);
}

export async function fetchIssueComments(issueId: string): Promise<IssueComment[]> {
  const { comments } = await request<{ comments: IssueComment[] }>(
    `/board/issues/${encodeURIComponent(issueId)}/comments`
  );
  return comments;
}

/** Posts a comment; returns all comments afterwards */
export async function addIssueComment(issueId: string, body: string): Promise<IssueComment[]> {
  const { comments } = await request<{ comments: IssueComment[] }>(
    `/board/issues/${encodeURIComponent(issueId)}/comments`,
    { method: 'POST', body: JSON.stringify({ body }) }
  );
  return comments;
}

/** Title, body and labels of an issue by repo and number (for issues not on the board) */
export function fetchIssueSummary(repo: string, number: number): Promise<IssueSummary> {
  return request<IssueSummary>(`/board/issue?repo=${encodeURIComponent(repo)}&number=${number}`);
}

/** Replaces the label set of an issue that is not on the board */
export function setIssueLabels(issueId: string, labels: string[]): Promise<IssueSummary> {
  return request<IssueSummary>(`/board/issues/${encodeURIComponent(issueId)}/labels`, {
    method: 'PUT',
    body: JSON.stringify({ labels }),
  });
}

/** Creates the issue and adds it to the board project; returns the new board item */
export function createBoardIssue(input: BoardIssueCreate): Promise<BoardItem> {
  return request<BoardItem>('/board/issues', { method: 'POST', body: JSON.stringify(input) });
}

/** Edits the issue behind a board item; returns the item as GitHub has it afterwards */
export function updateBoardIssue(itemId: string, patch: BoardIssuePatch): Promise<BoardItem> {
  return request<BoardItem>(`/board/items/${encodeURIComponent(itemId)}/issue`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

/** Local checkout of a GitHub repo ("owner/name"), null if none is known */
export async function fetchRepoPath(repo: string): Promise<string | null> {
  const { path } = await request<{ path: string | null }>(
    `/board/repo-path?repo=${encodeURIComponent(repo)}`
  );
  return path;
}

export function fetchBoardSettings(): Promise<BoardSettings> {
  return request<BoardSettings>('/board/settings');
}

/** Partial update; returns the full stored settings. Changing `source` drops the item cache. */
export function updateBoardSettings(patch: Partial<BoardSettings>): Promise<BoardSettings> {
  return request<BoardSettings>('/board/settings', {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

/** The workflow provider (null: none loaded) */
export async function getWorkflowProvider(): Promise<WorkflowProviderInfo | null> {
  return (await request<{ provider: WorkflowProviderInfo | null }>('/workflow')).provider;
}

/** Starts or wakes the issue now; the provider's labels must already be set */
export function startWorkflow(url: string): Promise<StartResult> {
  return request('/workflow/start', { method: 'POST', body: JSON.stringify({ url }) });
}

/** Gives a GO; the server refuses (409) unless the fresh state offers it */
export function sendGo(
  itemId: string,
  kind: string
): Promise<{ ok: true; item?: BoardItem; note?: string; start?: StartResult }> {
  return request('/workflow/go', {
    method: 'POST',
    body: JSON.stringify({ itemId, go: { kind } }),
  });
}
