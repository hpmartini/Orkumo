import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SOURCES,
  createSearchIndex,
  scoreDoc,
  searchRoots,
  subsequence,
  transcriptMessages,
} from '../server/services/globalSearch.js';

// Sentinels that must never be found: tool output, secrets, source code
const SENTINEL_TOOL = 'zebratoolsentinel';
const SENTINEL_ENV = 'zebraenvsentinel';
const SENTINEL_CODE = 'zebracodesentinel';
const SENTINEL_ATTACH = 'zebraattachsentinel';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'globalsearch-'));
const agentFiles = path.join(home, 'orkumo-data', 'agent-files');
const write = (rel, text) => {
  const file = path.join(home, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const NOW = new Date().toISOString();

beforeAll(() => {
  // Claude transcript: prompt, prose reply, tool call, tool result with a sentinel
  write(
    '.claude/projects/-tmp-proj/11111111-1111-4111-8111-111111111111.jsonl',
    jsonl([
      {
        type: 'user',
        cwd: '/tmp/proj',
        sessionId: 's1',
        timestamp: NOW,
        message: { role: 'user', content: 'Bitte baue den Kolibri-Export' },
      },
      {
        type: 'user',
        isMeta: true,
        timestamp: NOW,
        message: { role: 'user', content: 'meta kolibri hidden' },
      },
      {
        type: 'user',
        timestamp: NOW,
        message: { role: 'user', content: '<system-reminder>kolibri injected</system-reminder>' },
      },
      {
        type: 'assistant',
        timestamp: NOW,
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Der Kolibri-Export ist fertig.' },
            {
              type: 'tool_use',
              id: 't1',
              name: 'Bash',
              input: { command: `echo ${SENTINEL_TOOL}` },
            },
          ],
        },
      },
      {
        type: 'user',
        timestamp: NOW,
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 't1',
              content: [{ type: 'text', text: SENTINEL_TOOL }],
            },
          ],
        },
      },
    ])
  );
  // a sub-agent transcript one folder deeper is not a session of its own
  write(
    '.claude/projects/-tmp-proj/11111111-1111-4111-8111-111111111111/subagents/agent-a.jsonl',
    jsonl([{ type: 'user', timestamp: NOW, message: { role: 'user', content: 'subagentnurtief' } }])
  );
  // Codex rollout
  write(
    '.codex/sessions/2026/12/14/rollout-x.jsonl',
    jsonl([
      { type: 'session_meta', timestamp: NOW, payload: { id: 'c1', cwd: '/tmp/codexproj' } },
      {
        type: 'response_item',
        timestamp: NOW,
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: '# AGENTS.md instructions marmot' }],
        },
      },
      {
        type: 'response_item',
        timestamp: NOW,
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'Wo liegt der Marmot-Parser?' }],
        },
      },
      {
        type: 'response_item',
        timestamp: NOW,
        payload: { type: 'function_call_output', output: SENTINEL_TOOL },
      },
    ])
  );
  // omp session
  write(
    '.omp/agent/sessions/--tmp-omp--/2026-12-14_o1.jsonl',
    jsonl([
      { type: 'session', id: 'o1', cwd: '/tmp/omp', timestamp: NOW },
      {
        type: 'message',
        timestamp: NOW,
        message: { role: 'user', content: [{ type: 'text', text: 'Pelikan-Plan schreiben' }] },
      },
      {
        type: 'message',
        timestamp: NOW,
        message: { role: 'toolResult', content: [{ type: 'text', text: SENTINEL_TOOL }] },
      },
    ])
  );
  // histories
  write(
    '.claude/history.jsonl',
    jsonl([{ display: 'suche den Quokka-Bug', project: '/tmp/proj', timestamp: Date.now() }])
  );
  write(
    '.codex/history.jsonl',
    jsonl([{ session_id: 'c1', ts: Math.floor(Date.now() / 1000), text: 'codex Quokka frage' }])
  );
  // memories, plus a secret next to them
  write(
    '.claude/projects/-tmp-proj/memory/flamingo.md',
    '---\nname: flamingo-regel\ndescription: Flamingo immer zuerst\n---\nFlamingo-Inhalt'
  );
  write('.claude/projects/-tmp-proj/memory/.env', `TOKEN=${SENTINEL_ENV}`);
  write('.claude/projects/-tmp-proj/memory/key.pem', SENTINEL_ENV);
  write('.claude/projects/-tmp-proj/memory/.secrets.md', SENTINEL_ENV);
  write('orkumo-data/agent-files/aaaa/.env.md', SENTINEL_ATTACH);
  // project source code with a sentinel: never a source
  write('proj/src/app.ts', `const x = '${SENTINEL_CODE}';`);
  write('.claude/projects/-tmp-proj/memory/../src.ts', `// ${SENTINEL_CODE}`);
  // agents of three harnesses
  write(
    '.claude/agents/okapi-reviewer.md',
    '---\nname: okapi-reviewer\ndescription: reviews okapi\n---\nbody'
  );
  write('.omp/agent/agents/okapi-schneider.md', '# Okapi Schneider\ncuts issues');
  write('.codex/agents/okapi-arch.toml', 'name = "okapi-arch"\ndescription = "architecture"');
  // agent files: text indexed, code not
  write('orkumo-data/agent-files/aaaa/notiz.md', 'Tukan-Notiz für den Agenten');
  write('orkumo-data/agent-files/aaaa/code.ts', `// ${SENTINEL_ATTACH}`);
  write('orkumo-data/agent-files/aaaa/.env', `X=${SENTINEL_ATTACH}`);
  // Postfach DB with the Cockpit
  const db = path.join(home, '.local/state/postfach/postfach.db');
  fs.mkdirSync(path.dirname(db), { recursive: true });
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const h = new DatabaseSync(db);
  h.exec(
    'CREATE TABLE cockpit_eintrag (id TEXT PRIMARY KEY, pos INTEGER, abschnitt TEXT, eltern TEXT, ebene INTEGER, titel TEXT, status TEXT, antwort TEXT, koerper TEXT, an TEXT, von TEXT, geprueft TEXT, pruefung TEXT, erstellt TEXT, geaendert TEXT)'
  );
  h.prepare(
    'INSERT INTO cockpit_eintrag (id,pos,abschnitt,titel,status,koerper,antwort,geaendert) VALUES (?,?,?,?,?,?,?,?)'
  ).run('E-1', 1, 'Entscheidungen', 'Lemur-Freigabe', 'offen', 'Soll der Lemur live?', '', NOW);
  h.close();
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

const index = () =>
  createSearchIndex({
    roots: searchRoots({ ORKUMO_SEARCH_HOME: home, ORKUMO_SEARCH_AGENT_FILES: agentFiles }),
    sessions: () => [
      {
        sessionId: 's9',
        name: 'Gepard-Sitzung',
        cwd: '/tmp/gepard',
        state: 'running',
        lastActivity: NOW,
      },
    ],
  });

describe('globalSearch', () => {
  it('registers exactly the seven agent-world sources, no source code or filesystem', () => {
    expect(SOURCES.map((s) => s.id)).toEqual([
      'sessions',
      'agents',
      'transcripts',
      'cockpit',
      'history',
      'memories',
      'agentFiles',
    ]);
    expect(
      SOURCES.some((s) => /code|file ?system|fs|files$/i.test(s.id) && s.id !== 'agentFiles')
    ).toBe(false);
  });

  it('finds at least one hit in every source', async () => {
    const ix = index();
    await ix.refresh();
    const sourceOf = (q) => new Set(ix.search(q).map((h) => h.source));
    expect(sourceOf('gepard')).toContain('sessions');
    expect([...sourceOf('okapi')].filter((s) => s === 'agents')).toHaveLength(1);
    expect(ix.search('okapi', { sources: ['agents'] })).toHaveLength(3);
    expect(sourceOf('kolibri')).toContain('transcripts');
    expect(sourceOf('marmot')).toContain('transcripts');
    expect(sourceOf('pelikan')).toContain('transcripts');
    expect(sourceOf('lemur')).toContain('cockpit');
    expect(sourceOf('quokka')).toContain('history');
    expect(ix.search('quokka', { sources: ['history'] })).toHaveLength(2);
    expect(sourceOf('flamingo')).toContain('memories');
    expect(sourceOf('tukan')).toContain('agentFiles');
  });

  it('never indexes tool output, secrets, source code or sub-agent transcripts', async () => {
    const ix = index();
    await ix.refresh();
    for (const s of [
      SENTINEL_TOOL,
      SENTINEL_ENV,
      SENTINEL_CODE,
      SENTINEL_ATTACH,
      'subagentnurtief',
    ])
      expect(ix.search(s), s).toEqual([]);
    // injected harness context is no prompt
    expect(ix.search('injected')).toEqual([]);
    expect(ix.search('hidden')).toEqual([]);
    expect(ix.search('instructions marmot')).toEqual([]);
  });

  it('gives hits context and a snippet around the match', async () => {
    const ix = index();
    await ix.refresh();
    const [hit] = ix.search('marmot-parser');
    expect(hit.context).toContain('Codex');
    expect(hit.context).toContain('codexproj');
    expect(hit.context).toMatch(/ · Prompt$/);
    const reply = ix.search('kolibri-export ist fertig').find((h) => h.source === 'transcripts');
    expect(reply.context).toMatch(/ · Reply$/);
    expect(hit.preview).toContain('Marmot-Parser');
    const [cockpit] = ix.search('lemur live');
    expect(cockpit.context).toContain('E-1');
    expect(cockpit.snippet.toLowerCase()).toContain('live');
  });

  it('filters by source', async () => {
    const ix = index();
    await ix.refresh();
    expect(ix.search('quokka', { sources: ['memories'] })).toEqual([]);
    expect(ix.search('quokka', { sources: ['history'] }).every((h) => h.source === 'history')).toBe(
      true
    );
  });

  it('matches fuzzy subsequences in titles', async () => {
    expect(subsequence('lmrf', 'lemur-freigabe')).not.toBeNull();
    const ix = index();
    await ix.refresh();
    expect(ix.search('lmrfrg').map((h) => h.source)).toContain('cockpit');
  });

  it('rejects fuzzy matches scattered across a long title', () => {
    const doc = {
      _title: 'please review all open notes, then write a summary for the team channel',
      _body: '',
    };
    expect(scoreDoc(doc, ['lantern'], 'lantern')).toBeNull();
    const near = { _title: 'claude-p-hintergrund-limit', _body: '' };
    expect(scoreDoc(near, ['lantern'], 'lantern')).toBeNull();
    expect(scoreDoc({ _title: 'global search', _body: '' }, ['glbsrch'], 'glbsrch')).not.toBeNull();
    const close = { _title: 'lemur-freigabe', _body: '' };
    expect(scoreDoc(close, ['lmrf'], 'lmrf')).not.toBeNull();
  });

  it('re-reads only changed files on refresh', async () => {
    const ix = index();
    await ix.refresh();
    expect(ix.search('nashorn')).toEqual([]);
    write('.claude/projects/-tmp-proj/memory/nashorn.md', '# Nashorn\nneu');
    await ix.refresh();
    expect(ix.search('nashorn').map((h) => h.source)).toEqual(['memories']);
  });

  it('forgets cached files that are gone', async () => {
    const ix = index();
    write('.claude/projects/-tmp-proj/memory/fluechtig.md', '# Flüchtig\nweg');
    await ix.refresh();
    const before = ix.stats().cachedFiles;
    fs.rmSync(path.join(home, '.claude/projects/-tmp-proj/memory/fluechtig.md'));
    await ix.refresh();
    expect(ix.stats().cachedFiles).toBe(before - 1);
  });

  it('keeps prompts and prose only from a transcript', () => {
    const t = transcriptMessages(
      'omp',
      jsonl([
        { type: 'message', message: { role: 'user', content: 'hallo' } },
        { type: 'message', message: { role: 'toolResult', content: 'geheim' } },
        {
          type: 'message',
          message: {
            role: 'assistant',
            content: [
              { type: 'toolCall', arguments: { x: 'geheim' } },
              { type: 'text', text: 'antwort' },
            ],
          },
        },
      ])
    );
    expect(t.messages.map((m) => m.text)).toEqual(['hallo', 'antwort']);
  });
});

describe('a rebuild does not stall the event loop (#420)', () => {
  it('lets other work run between the files it reads', async () => {
    const own = fs.mkdtempSync(path.join(os.tmpdir(), 'globalsearch-turns-'));
    const FILES = 30;
    for (let i = 0; i < FILES; i++) {
      const dir = path.join(own, '.claude', 'projects', `-p${i}`);
      fs.mkdirSync(path.join(dir, 'memory'), { recursive: true });
      const user = {
        type: 'user',
        timestamp: NOW,
        message: { role: 'user', content: `turn ${i}` },
      };
      fs.writeFileSync(path.join(dir, `${i}.jsonl`), jsonl([user]));
      fs.writeFileSync(path.join(dir, 'memory', 'm.md'), `# note ${i}\n`);
    }
    const index = createSearchIndex({ roots: searchRoots({ ORKUMO_SEARCH_HOME: own }) });
    let turns = 0;
    let running = true;
    const count = () => {
      turns++;
      if (running) setImmediate(count);
    };
    setImmediate(count);
    await index.refresh();
    running = false;
    fs.rmSync(own, { recursive: true, force: true });
    expect(index.stats().docs).toBe(2 * FILES);
    expect(turns).toBeGreaterThanOrEqual(2 * FILES - 1);
  });
});
