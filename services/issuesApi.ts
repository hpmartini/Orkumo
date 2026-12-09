/**
 * API client for the Issues mode (`/api/issues`).
 */
import type { IssueListResponse, RepoIssueState } from '../types';
import { request } from './boardApi';

/** Issues of the projects' repos; refresh=true bypasses the server's cache (manual refresh) */
export function fetchIssues(state: RepoIssueState, refresh = false): Promise<IssueListResponse> {
  const params = new URLSearchParams({ state });
  if (refresh) params.set('refresh', '1');
  return request<IssueListResponse>(`/issues?${params}`);
}
