import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { IssueListResponse, RepoIssue } from '../types';
import { IssuesPage } from '../components/IssuesView';
import { fetchIssues } from '../services/issuesApi';

vi.mock('../services/issuesApi', () => ({ fetchIssues: vi.fn() }));
// The real modal loads the board; the list itself never opens it here
vi.mock('../components/BoardView/IssueModal', () => ({ IssueModal: () => null }));

const issue = (number: number, patch: Partial<RepoIssue> = {}): RepoIssue => ({
  id: `I_${number}`,
  repo: 'o/r',
  number,
  title: `Issue ${number}`,
  url: `https://github.com/o/r/issues/${number}`,
  state: 'open',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: new Date().toISOString(),
  closedAt: null,
  author: 'dev',
  labels: [],
  assignees: [],
  milestone: null,
  comments: 0,
  onBoard: false,
  ...patch,
});

const response: IssueListResponse = {
  repos: ['o/r', 'o/other'],
  issues: [
    issue(1, { labels: [{ name: 'bug', color: 'd73a4a' }] }),
    issue(2, { repo: 'o/other' }),
    issue(3, { repo: 'o/other' }),
  ],
  errors: [],
};

const oneRepo: IssueListResponse = {
  repos: ['o/r'],
  issues: [issue(1), issue(2)],
  errors: [],
};

const rows = () => screen.queryAllByRole('button', { name: /^o\/\w+#\d+ / });
const heads = () => screen.queryAllByRole('heading');
const prefixIn = (row: HTMLElement) => row.querySelector('[data-repo-prefix]');

const renderPage = (route = '/issues') =>
  render(<IssuesPage active sessions={[]} />, {
    wrapper: ({ children }) => <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>,
  });

beforeEach(() => {
  vi.mocked(fetchIssues).mockReset();
  vi.mocked(fetchIssues).mockResolvedValue(response);
});

describe('IssuesPage - repo heads (#327)', () => {
  it('groups the list by repo when no grouping is chosen and several repos are listed', async () => {
    renderPage();
    await waitFor(() => expect(rows()).toHaveLength(3));

    const head = heads();
    expect(head).toHaveLength(2);
    expect(within(head[0]).getByText('o/other')).toBeInTheDocument();
    expect(within(head[0]).getByText('2')).toBeInTheDocument();
    expect(within(head[1]).getByText('o/r')).toBeInTheDocument();
    expect(within(head[1]).getByText('1')).toBeInTheDocument();
  });

  it('drops the small repo prefix of the rows while the list is grouped by repo', async () => {
    renderPage();
    await waitFor(() => expect(rows()).toHaveLength(3));
    for (const row of rows()) expect(prefixIn(row)).toBeNull();
  });

  it('lists a single repo without a head and keeps the repo prefix', async () => {
    vi.mocked(fetchIssues).mockResolvedValue(oneRepo);
    renderPage();
    await waitFor(() => expect(rows()).toHaveLength(2));

    expect(heads()).toHaveLength(0);
    expect(prefixIn(rows()[0])).not.toBeNull();
  });

  it('keeps the repo prefix when the list is grouped by label', async () => {
    renderPage('/issues?group=label');
    await waitFor(() => expect(rows()).toHaveLength(3));

    expect(within(heads()[0]).getByText('bug')).toBeInTheDocument();
    expect(prefixIn(rows()[0])).not.toBeNull();
  });

  it('shows the same head for the explicit repo grouping', async () => {
    renderPage('/issues?group=repo');
    await waitFor(() => expect(rows()).toHaveLength(3));

    expect(heads()).toHaveLength(2);
    expect(within(heads()[0]).getByText('o/other')).toBeInTheDocument();
    for (const row of rows()) expect(prefixIn(row)).toBeNull();
  });
});
