import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { agentViewSettingsSchema } from '../server/schemas/agentViewSettings.js';
import { runGate, startGateRefusal } from '../server/services/startGate.js';

// The start gate: agent-requested starts pass only when the configured command exits 0 (fail-closed)
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'start-gate-'));
const gate = (code, line) => {
  const file = path.join(dir, `gate-${code}`);
  fs.writeFileSync(file, `#!/bin/sh\necho "${line}" >&2\nexit ${code}\n`, { mode: 0o755 });
  return [file, 'quota', 'claude'];
};
const agent = { ui: false, harness: 'claude' };

describe('startGateRefusal', () => {
  it('lets a start through when the gate exits 0', async () => {
    expect(await startGateRefusal(agent, { startGate: gate(0, 'frei') })).toBeNull();
  });

  it('refuses with the gate reason when it exits non-zero (over plan, unreadable)', async () => {
    for (const code of [3, 4]) {
      const refusal = await startGateRefusal(agent, {
        startGate: gate(code, `Claude-Start verweigert: Code ${code}`),
      });
      expect(refusal?.status).toBe(429);
      expect(refusal?.error).toContain(`exit ${code}): Claude-Start verweigert: Code ${code}`);
    }
  });

  it('refuses when the gate cannot run (fail-closed)', async () => {
    const refusal = await startGateRefusal(agent, { startGate: [path.join(dir, 'missing')] });
    expect(refusal?.status).toBe(429);
    expect(refusal?.error).toContain('exit none');
  });

  it('never asks for the UI, for a start of another harness or without a configured gate', async () => {
    const run = async () => {
      throw new Error('must not run');
    };
    expect(await startGateRefusal({ ...agent, ui: true }, { startGate: ['x'] }, run)).toBeNull();
    for (const harness of ['omp', 'codex'])
      expect(await startGateRefusal({ ...agent, harness }, { startGate: ['x'] }, run)).toBeNull();
    expect(await startGateRefusal(agent, {}, run)).toBeNull();
    expect(await startGateRefusal(agent, { startGate: null }, run)).toBeNull();
  });

  it('asks for a start whose harness is missing or unknown (fail-closed)', async () => {
    for (const harness of [undefined, '', 'Claude', 'claude-code']) {
      const refusal = await startGateRefusal(
        { ui: false, harness },
        { startGate: gate(3, 'nein') }
      );
      expect(refusal?.status).toBe(429);
    }
  });

  it('runGate reports the first output line', async () => {
    expect(await runGate(gate(3, 'zeile eins'))).toEqual({ code: 3, out: 'zeile eins' });
  });

  it('the settings schema takes an argv or null and rejects anything else', () => {
    expect(
      agentViewSettingsSchema.safeParse({ startGate: ['mw', 'quota', 'claude'] }).success
    ).toBe(true);
    expect(agentViewSettingsSchema.safeParse({ startGate: null }).success).toBe(true);
    expect(agentViewSettingsSchema.safeParse({ startGate: 'mw quota claude' }).success).toBe(false);
    expect(agentViewSettingsSchema.safeParse({ startGate: [] }).success).toBe(false);
  });
});
