#!/usr/bin/env node
// `gh` of a test app (funktionen-app.sh, GITHUB=stub): one repository with issues, a board and pull requests
// in <dir>/github.json. Answers the queries of boardService, issueListService and agentContextService and
// `gh pr create|list|view|merge`, as an agent calls them. Nothing leaves the machine; every call is logged to
// <dir>/gh.log, an unknown one fails loudly.
// Usage: GH_STUB_DIR=<dir> gh …
import fs from 'node:fs';
import path from 'node:path';

const dir = process.env.GH_STUB_DIR;
const file = path.join(dir, 'github.json');
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'gh.log'), `${JSON.stringify(args).slice(0, 400)}\n`);

const SLUG = 'beispiel/proj';
const now = () => new Date().toISOString();
const STATUS = ['Backlog', 'Ready', 'In Progress', 'Done'].map((name, i) => ({
  id: `st-${i}`,
  name,
  color: ['GRAY', 'BLUE', 'YELLOW', 'GREEN'][i],
}));
const LABELS = [
  { id: 'l-1', name: 'bug', color: 'd73a4a' },
  { id: 'l-2', name: 'feature', color: '0e8a16' },
];
const issue = (number, title, body, status, labels = []) => ({
  number,
  title,
  body,
  status,
  labels,
  state: 'OPEN',
  comments: [],
  createdAt: '2026-12-01T08:00:00Z',
  updatedAt: '2026-12-10T08:00:00Z',
});
const load = () => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {
      stamp: now(),
      pulls: [],
      issues: [
        issue(1, 'Antwort auf die große Frage prüfen', 'Die Zahl in `index.ts` prüfen.', 'st-1', [
          'bug',
        ]),
        issue(2, 'README ergänzen', 'Ein Satz zum Zweck fehlt.', 'st-0', ['feature']),
        issue(3, 'Alte Skripte entfernen', '', 'st-2'),
      ],
    };
  }
};
const db = load();
const save = () => {
  db.stamp = now();
  fs.writeFileSync(`${file}.${process.pid}`, JSON.stringify(db));
  fs.renameSync(`${file}.${process.pid}`, file);
};
const out = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const die = (why) => {
  process.stderr.write(`gh-stub: ${why}\n`);
  process.exit(1);
};
const LAST = { pageInfo: { hasNextPage: false, endCursor: null } };
const url = (kind, n) => `https://github.com/${SLUG}/${kind}/${n}`;
const repository = { nameWithOwner: SLUG };
const byId = (id) =>
  db.issues.find((i) => [`I_${i.number}`, `PVTI_${i.number}`].includes(id)) ?? die(`no issue ${id}`);

const pullNode = (p) => ({
  __typename: 'PullRequest',
  number: p.number,
  url: url('pull', p.number),
  title: p.title,
  state: p.state,
  repository,
  statusCheckRollup: { state: 'SUCCESS' },
});
const issueNode = (i) => ({
  __typename: 'Issue',
  id: `I_${i.number}`,
  number: i.number,
  title: i.title,
  body: i.body,
  url: url('issues', i.number),
  state: i.state,
  stateReason: i.state === 'CLOSED' ? 'COMPLETED' : null,
  createdAt: i.createdAt,
  updatedAt: i.updatedAt,
  closedAt: i.state === 'CLOSED' ? i.updatedAt : null,
  author: { login: 'beispiel' },
  repository,
  parent: null,
  subIssuesSummary: { total: 0, completed: 0 },
  subIssues: { ...LAST, nodes: [] },
  labels: { nodes: LABELS.filter((l) => i.labels.includes(l.name)) },
  milestone: null,
  assignees: { nodes: [] },
  closedByPullRequestsReferences: {
    nodes: db.pulls.filter((p) => p.closes === i.number).map(pullNode),
  },
  comments: {
    ...LAST,
    totalCount: i.comments.length,
    nodes: i.comments.map((c, n) => ({
      id: `C_${i.number}_${n}`,
      url: `${url('issues', i.number)}#c${n}`,
      author: { login: 'beispiel' },
      ...c,
    })),
  },
  projectItems: { nodes: [{ project: { number: 1, owner: { login: 'beispiel' } } }] },
});
const itemNode = (i) => ({
  id: `PVTI_${i.number}`,
  fieldValueByName: { optionId: i.status },
  content: issueNode(i),
});

/** Variables of `gh api graphql`: -f k=v, -F k=v, -f k[]=v */
function variables() {
  const vars = {};
  args.forEach((flag, n) => {
    if (flag !== '-f' && flag !== '-F') return;
    const at = args[n + 1].indexOf('=');
    const key = args[n + 1].slice(0, at);
    const value = args[n + 1].slice(at + 1);
    if (key.endsWith('[]')) (vars[key.slice(0, -2)] ??= []).push(value);
    else vars[key] = value;
  });
  return vars;
}

function graphql() {
  const { query, ...v } = variables();
  const has = (text) => query.includes(text);
  const touch = (i, change) => {
    Object.assign(i, change, { updatedAt: now() });
    save();
  };
  if (has('updateProjectV2ItemFieldValue')) {
    touch(byId(v.itemId), { status: v.optionId });
    return { updateProjectV2ItemFieldValue: { projectV2Item: { id: v.itemId } } };
  }
  if (has('createIssue(')) {
    const n = Math.max(...db.issues.map((i) => i.number), ...db.pulls.map((p) => p.number)) + 1;
    const labels = LABELS.filter((l) => v.labelIds?.includes(l.id)).map((l) => l.name);
    db.issues.push({ ...issue(n, v.title, v.body ?? '', 'st-0', labels), createdAt: now() });
    save();
    return { createIssue: { issue: { id: `I_${n}`, number: n, url: url('issues', n) } } };
  }
  if (has('addProjectV2ItemById'))
    return { addProjectV2ItemById: { item: { id: v.contentId.replace('I_', 'PVTI_') } } };
  if (has('addComment(')) {
    byId(v.id).comments.push({ body: v.body, createdAt: now() });
    save();
    return { addComment: { commentEdge: { node: { id: 'C_new' } } } };
  }
  if (has('closeIssue(') || has('reopenIssue(')) {
    touch(byId(v.id), { state: has('closeIssue(') ? 'CLOSED' : 'OPEN' });
    return { closeIssue: { issue: { id: v.id } }, reopenIssue: { issue: { id: v.id } } };
  }
  if (has('updateIssue(')) {
    const change = {};
    if (v.title !== undefined) change.title = v.title;
    if (v.body !== undefined) change.body = v.body;
    if (v.labelIds)
      change.labels = LABELS.filter((l) => v.labelIds.includes(l.id)).map((l) => l.name);
    touch(byId(v.id), change);
    return { updateIssue: { issue: { id: v.id } } };
  }
  if (has('mutation')) return die(`unknown mutation ${query.slice(0, 120)}`);
  if (has('projectV2(number'))
    return {
      rateLimit: { cost: 1, remaining: 5000 },
      repositoryOwner: {
        projectV2: {
          id: 'PVT_1',
          title: 'Beispiel',
          updatedAt: db.stamp,
          field: { id: 'F_1', options: STATUS },
          items: { ...LAST, nodes: db.issues.map(itemNode) },
        },
      },
    };
  if (has('node(id:$id)'))
    return { node: has('on ProjectV2Item') ? itemNode(byId(v.id)) : issueNode(byId(v.id)) };
  if (has('assignableUsers'))
    return {
      repository: {
        id: 'R_1',
        labels: { ...LAST, nodes: LABELS },
        assignableUsers: { ...LAST, nodes: [{ id: 'U_1', login: 'beispiel' }] },
        milestones: { ...LAST, nodes: [] },
      },
    };
  if (has('issue(number:$number)')) return { repository: { issue: { id: `I_${v.number}` } } };
  if (has('issues(states:$states'))
    return {
      repository: {
        issues: {
          ...LAST,
          nodes: db.issues.filter((i) => (v.states ?? ['OPEN']).includes(i.state)).map(issueNode),
        },
      },
    };
  return die(`unknown query ${query.slice(0, 160)}`);
}

const restPull = (p) => ({
  number: p.number,
  title: p.title,
  html_url: url('pull', p.number),
  user: { login: 'beispiel', type: 'User' },
  draft: false,
  head: { ref: p.head, sha: p.sha },
  base: { ref: 'main' },
  updated_at: p.updatedAt,
  mergeable: true,
  mergeable_state: 'clean',
});
function rest(route) {
  const open = db.pulls.filter((p) => p.state === 'OPEN');
  if (/\/issues\?/.test(route))
    return [
      ...db.issues.filter((i) => i.state === 'OPEN').map((i) => ({ number: i.number })),
      ...open.map((p) => ({ number: p.number, pull_request: {} })),
    ];
  if (/\/pulls\?/.test(route)) return open.map(restPull);
  const one = /\/pulls\/(\d+)$/.exec(route);
  if (one) return restPull(db.pulls.find((p) => p.number === Number(one[1])));
  if (/\/reviews/.test(route)) return [];
  if (/\/status/.test(route)) return { statuses: [{ state: 'success' }] };
  if (/\/check-runs/.test(route))
    return { check_runs: [{ status: 'completed', conclusion: 'success' }] };
  return die(`unknown route ${route}`);
}

const option = (name) => {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
};
if (args[0] === 'api' && args[1] === 'graphql') out({ data: graphql() });
else if (args[0] === 'api' && args.includes('-i')) {
  const body = JSON.stringify(rest(args.at(-1)));
  process.stdout.write(`HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n${body}\n`);
} else if (args[0] === 'api' && args.includes('user/repos')) {
  out({
    slug: SLUG,
    private: false,
    fork: false,
    archived: false,
    pushedAt: now(),
    description: '',
  });
} else if (args[0] === 'pr' && args[1] === 'create') {
  const number = Math.max(...db.issues.map((i) => i.number), ...db.pulls.map((p) => p.number)) + 1;
  const closes = Number(/#(\d+)/.exec(option('--body') ?? '')?.[1]) || null;
  db.pulls.push({
    number,
    title: option('--title') ?? `PR ${number}`,
    head: option('--head') ?? 'main',
    sha: String(number).padStart(40, 'a'),
    state: 'OPEN',
    closes,
    updatedAt: now(),
  });
  save();
  process.stdout.write(`${url('pull', number)}\n`);
} else if (args[0] === 'auth') process.stdout.write('github.com: logged in (stub)\n');
else die(`unknown call ${args.join(' ').slice(0, 160)}`);
