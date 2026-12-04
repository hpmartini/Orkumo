/**
 * How the server learns the per-launch renderer secret. It never comes through the environment:
 * any process of the same user can read a process's environment (`ps -E`), and `delete
 * process.env.X` does not clear the block the OS keeps from process start.
 *
 *  - Electron main forks the server with an IPC channel and sends `{ type: 'renderer-secret',
 *    secret }` right after the fork.
 *  - A plain `node server/index.js` has no secret and fails closed (no renderer is trusted). For
 *    development, DEVORBIT_RENDERER_SECRET_FILE may name a 0600 file owned by this user; it is
 *    read once and deleted.
 *  - DEVORBIT_RENDERER_SECRET itself is ignored, and removed from the env so no child inherits it.
 */
import fs from 'fs';

export const RENDERER_SECRET_MESSAGE = 'renderer-secret';
const FILE_VAR = 'DEVORBIT_RENDERER_SECRET_FILE';
const ENV_VAR = 'DEVORBIT_RENDERER_SECRET';

/** The secret in a dev secret file, or '' (symlink, not ours, readable by others, unreadable) */
function takeSecretFile(file) {
  try {
    const st = fs.lstatSync(file);
    const mine = typeof process.getuid !== 'function' || st.uid === process.getuid();
    const private0600 = (st.mode & 0o077) === 0;
    const secret = st.isFile() && mine && private0600 ? fs.readFileSync(file, 'utf8').trim() : '';
    if (!st.isDirectory()) fs.unlinkSync(file);
    return secret;
  } catch {
    return '';
  }
}

/**
 * @param {{ proc?: { env: Record<string, string | undefined>, on: Function }, set: (secret: string) => void }} deps
 */
export function installRendererSecretChannel({ proc = process, set }) {
  const file = proc.env[FILE_VAR];
  delete proc.env[ENV_VAR];
  delete proc.env[FILE_VAR];
  let taken = false;
  const take = (secret) => {
    if (taken || typeof secret !== 'string' || !secret) return;
    taken = true;
    set(secret);
  };
  if (file) take(takeSecretFile(file));
  proc.on('message', (msg) => {
    if (msg && typeof msg === 'object' && msg.type === RENDERER_SECRET_MESSAGE) take(msg.secret);
  });
}
