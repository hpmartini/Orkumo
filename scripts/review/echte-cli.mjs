// Config folders for the real claude and omp in a test app (funktionen-app.sh CLI=echt): both ask the
// local model stub, know the folders and take a pending handoff with the hooks of the handoff-reset skill.
// Usage: HANDOFF=<skill folder> node scripts/review/echte-cli.mjs <dir> <modelPort>
import fs from 'fs';
import path from 'path';

const [fx, port] = process.argv.slice(2);
const root = fs.realpathSync(fx);
const skill = process.env.HANDOFF;
const folders = ['proj', 'proj2', 'userdata/data/orchestrator', 'userdata/orchestrator'];
const trusted = Object.fromEntries(
  folders.map((f) => [
    path.join(root, f),
    { hasTrustDialogAccepted: true, projectOnboardingSeenCount: 1 },
  ])
);
fs.writeFileSync(
  path.join(root, 'claude/.claude.json'),
  JSON.stringify({
    hasCompletedOnboarding: true,
    theme: 'dark',
    customApiKeyResponses: { approved: ['stub'], rejected: [] },
    projects: trusted,
  })
);
const hook = `python3 -I "${skill}/scripts/handoff.py" claude-hook`;
fs.writeFileSync(
  path.join(root, 'claude/settings.json'),
  JSON.stringify({
    // `claude respawn` takes the gateway from here only
    env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}` },
    permissions: { defaultMode: 'default', allow: ['Bash'] },
    hooks: { SessionStart: [{ hooks: [{ type: 'command', command: hook }] }] },
  })
);
const omp = path.join(root, 'home/.omp/agent');
// as on a machine where omp ran before: the app watches these from its start
for (const folder of ['extensions', 'sessions', 'terminal-sessions'])
  fs.mkdirSync(path.join(omp, folder), { recursive: true });
fs.symlinkSync(
  path.join(skill, 'omp/handoff-reset.ts'),
  path.join(omp, 'extensions/handoff-reset.ts')
);
fs.writeFileSync(
  path.join(omp, 'config.yml'),
  'setupVersion: 3\nmodelRoles:\n  default: stub/stub-1\n'
);
fs.writeFileSync(
  path.join(omp, 'models.yml'),
  `providers:
  stub:
    baseUrl: http://127.0.0.1:${port}
    apiKey: stub
    api: anthropic-messages
    models:
      - id: stub-1
        name: Stub
        reasoning: false
        input: [text]
        contextWindow: 200000
        maxTokens: 8000
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
`
);
