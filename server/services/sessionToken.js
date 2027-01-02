/**
 * The secret that proves a report comes from the session it names (#336). Every agent start gets a
 * new one in its environment (`ORKUMO_SESSION_TOKEN`), also a resume:
 *
 * - a pane: set at spawn; its PTY holder reports the hash, so a restarted server still knows it and
 *   nothing is written to disk
 * - a background job: `claude --bg` hands no environment on, its settings file does. Each start of an
 *   orchestrator gets its own copy of the role profile with the token in `env`, readable by this user
 *   only, in `<data>/orchestrator-sessions` (outside the workspace)
 *
 * A session without one (started before this existed, or outside Orkumo) is recognised by the process
 * that calls instead (callerProcess.js).
 */
import fs from 'fs';
import path from 'path';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'crypto';
import { getDataPath } from './dataPath.js';

export const TOKEN_VAR = 'ORKUMO_SESSION_TOKEN';
export const TOKEN_HEADER = 'x-orkumo-session-token';

export const newToken = () => randomBytes(32).toString('base64url');
export const tokenHash = (token) =>
  token ? createHash('sha256').update(String(token)).digest('hex') : null;

/** Does `token` belong to `hash`? */
export function tokenMatches(token, hash) {
  const given = tokenHash(token);
  return !!given && !!hash && timingSafeEqual(Buffer.from(given), Buffer.from(hash));
}

const dir = () => path.join(getDataPath(), 'orchestrator-sessions');
const isTokenSettings = (file) => typeof file === 'string' && path.dirname(file) === dir();
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) || {};
  } catch {
    return {};
  }
};

/**
 * CLI `args` whose `--settings` is the orchestrator profile (or an earlier copy of it) with a fresh
 * copy and a new token in its place; any other args as they are.
 */
export function withFreshToken(args, profile) {
  const at = args.indexOf('--settings');
  if (at === -1 || (args[at + 1] !== profile && !isTokenSettings(args[at + 1]))) return args;
  const settings = readJson(profile);
  const file = path.join(dir(), `${randomUUID()}.json`);
  fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    file,
    JSON.stringify({ ...settings, env: { ...settings.env, [TOKEN_VAR]: newToken() } }),
    { mode: 0o600 }
  );
  return args.with(at + 1, file);
}

/**
 * Hash of the token a job was started with (its respawn flags name the settings); null: none. A
 * token that cannot be read gives a hash nothing matches: the job has one, so it must show it.
 */
export function jobTokenHash(flags = []) {
  const file = flags[flags.indexOf('--settings') + 1];
  if (!flags.includes('--settings') || !isTokenSettings(file)) return null;
  return tokenHash(readJson(file).env?.[TOKEN_VAR] ?? newToken());
}

/** Removes the copies no job in `flagLists` names any more; new ones (a start in flight) stay */
export function pruneTokenSettings(flagLists, now = Date.now()) {
  const used = new Set(flagLists.flat());
  let names = [];
  try {
    names = fs.readdirSync(dir());
  } catch {
    return; // none issued yet
  }
  for (const name of names) {
    const file = path.join(dir(), name);
    if (used.has(file)) continue;
    const age = now - (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? now);
    if (age > 10 * 60_000) fs.rmSync(file, { force: true });
  }
}
