import { describe, it, expect, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'session-token-'));
process.env.DEVORBIT_DATA_PATH = data;
const { withFreshToken, jobTokenHash, tokenMatches, pruneTokenSettings, TOKEN_VAR } =
  await import('../server/services/sessionToken.js');
afterAll(() => fs.rmSync(data, { recursive: true, force: true }));

const profile = path.join(data, 'orchestrator.json');
fs.writeFileSync(profile, JSON.stringify({ remoteControlAtStartup: true, env: { A: '1' } }));
const read = (args) => JSON.parse(fs.readFileSync(args[args.indexOf('--settings') + 1], 'utf8'));

describe('session token of an orchestrator job (#336)', () => {
  it('starts with a private copy of the profile that carries a token', () => {
    const args = withFreshToken(['--bg', '--settings', profile, '--', 'hi'], profile);
    expect(args.filter((_, i) => i !== 2)).toEqual(['--bg', '--settings', '--', 'hi']);
    expect(read(args)).toMatchObject({ remoteControlAtStartup: true, env: { A: '1' } });
    expect(fs.statSync(args[2]).mode & 0o777).toBe(0o600);
    expect(tokenMatches(read(args).env[TOKEN_VAR], jobTokenHash(args))).toBe(true);
  });

  it('a resume gets a new token: the old one no longer proves anything', () => {
    const first = withFreshToken(['--settings', profile], profile);
    const resumed = withFreshToken(first, profile);
    expect(tokenMatches(read(first).env[TOKEN_VAR], jobTokenHash(resumed))).toBe(false);
    expect(tokenMatches(read(resumed).env[TOKEN_VAR], jobTokenHash(resumed))).toBe(true);
  });

  it('a token that cannot be read is not "no token": nothing matches', () => {
    const args = withFreshToken(['--settings', profile], profile);
    const token = read(args).env[TOKEN_VAR];
    fs.writeFileSync(args[1], '{');
    expect(jobTokenHash(args)).not.toBeNull();
    expect(tokenMatches(token, jobTokenHash(args))).toBe(false);
  });

  it('leaves other settings alone; such a job has no token', () => {
    for (const args of [['--bg'], ['--settings', '/p/worker.json']]) {
      expect(withFreshToken(args, profile)).toBe(args);
      expect(jobTokenHash(args)).toBeNull();
    }
    expect(tokenMatches('x', null)).toBe(false);
    expect(
      tokenMatches(undefined, jobTokenHash(withFreshToken(['--settings', profile], profile)))
    ).toBe(false);
  });

  it('removes copies no job names, but not those of a start in flight', () => {
    const kept = withFreshToken(['--settings', profile], profile);
    const gone = withFreshToken(['--settings', profile], profile);
    pruneTokenSettings([kept]);
    expect(fs.existsSync(gone[1])).toBe(true);
    pruneTokenSettings([kept], Date.now() + 60 * 60_000);
    expect(fs.existsSync(gone[1])).toBe(false);
    expect(fs.existsSync(kept[1])).toBe(true);
  });
});
