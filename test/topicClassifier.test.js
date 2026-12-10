import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildPrompt,
  classifierArgs,
  classifierEnv,
  createClassifier,
  parseVerdict,
  TOPIC_MODEL,
} from '../server/services/topicClassifier.js';

const stub = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures/topic-claude-stub.mjs'
);
const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const tmpLog = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'topic-cls-'));
  dirs.push(d);
  return path.join(d, 'calls.jsonl');
};
const candidates = [{ id: 'th-1', slug: 'newsletter', name: 'Demo · Newsletter' }];

describe('topic classifier (AC-7)', () => {
  it('calls the small model without tools, settings or session', () => {
    const args = classifierArgs();
    expect(TOPIC_MODEL).toBe('haiku');
    expect(args).toEqual(
      expect.arrayContaining(['-p', '--model', 'haiku', '--no-session-persistence'])
    );
    expect(args[args.indexOf('--tools') + 1]).toBe('');
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('');
  });

  it('never hands the child an API key or an agent identity', () => {
    const env = classifierEnv({
      PATH: '/bin',
      HOME: '/home/demo',
      ANTHROPIC_API_KEY: 'sk-test',
      ANTHROPIC_AUTH_TOKEN: 'x',
      POSTFACH_ICH: 'abc',
      ORKUMO_PANE: 'p',
      CLAUDE_JOB_DIR: '/j',
      CLAUDECODE: '1',
    });
    // no telemetry or update check on the way: one call stays under the 3 s bound (AC-7)
    expect(env).toEqual({
      PATH: '/bin',
      HOME: '/home/demo',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    });
  });

  it('maps the model reference back to the thread id, and reads a new topic as a slug', () => {
    const { prompt, refs } = buildPrompt({ message: 'hello', candidates });
    expect(prompt).toContain('- T1: Demo · Newsletter [newsletter]');
    expect(parseVerdict('{"topic":"T1","confidence":0.9}', refs)).toEqual({
      thread: 'th-1',
      newTopic: null,
      confidence: 0.9,
    });
    expect(
      parseVerdict('```json\n{"topic":"new","name":"Büro Umzug","confidence":2}\n```', refs)
    ).toEqual({
      thread: null,
      newTopic: { slug: 'buero-umzug', name: 'Büro Umzug' },
      confidence: 1,
    });
    expect(() => parseVerdict('no idea', refs)).toThrow('no verdict');
  });

  it('runs the real child process and drops the API key on the way (stub binary)', async () => {
    const log = tmpLog();
    const classify = createClassifier({
      bin: stub,
      env: { ...process.env, ANTHROPIC_API_KEY: 'sk-test-must-not-leak', STUB_LOG: log },
    });
    const verdict = await classify({
      message: 'the release notes go out friday',
      candidates: [{ id: 'th-1', slug: 'release-notes', name: 'Demo · Release notes' }],
    });
    expect(verdict.thread).toBe('th-1');
    expect(verdict.ms).toBeGreaterThanOrEqual(0);
    const call = JSON.parse(fs.readFileSync(log, 'utf8').trim());
    expect(call).toMatchObject({ model: 'haiku', apiKey: 'unset', postfach: false, tools: '' });
  });

  it('fails (no verdict) when the model fails or hangs: the caller keeps the message where it is', async () => {
    const down = createClassifier({ bin: stub, env: process.env });
    await expect(down({ message: 'model-down', candidates })).rejects.toThrow(
      'classifier exited 1'
    );
    const hung = createClassifier({
      bin: stub,
      timeoutMs: 200,
      env: { ...process.env, STUB_DELAY_MS: '3000' },
    });
    await expect(hung({ message: 'newsletter', candidates })).rejects.toThrow('timed out');
    const missing = createClassifier({ bin: () => null });
    await expect(missing({ message: 'x', candidates })).rejects.toThrow('claude not found');
  });
});
