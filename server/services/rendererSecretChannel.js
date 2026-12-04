/**
 * How the server learns the per-launch renderer secret. It never comes through the environment:
 * any process of the same user can read a process's environment (`ps -E`), and `delete
 * process.env.X` does not clear the block the OS keeps from process start.
 *
 *  - Electron main forks the server with an IPC channel. The server announces `{ type:
 *    'renderer-secret-ready' }` once its listener is installed; main answers with `{ type:
 *    'renderer-secret', secret }`.
 *  - A plain `node server/index.js` has no secret and fails closed (no renderer is trusted). For
 *    development there is no other way in: no env variable and no file name a secret.
 *  - DEVORBIT_RENDERER_SECRET and DEVORBIT_RENDERER_SECRET_FILE are ignored, and removed from the
 *    env so no child inherits them.
 */

export const RENDERER_SECRET_MESSAGE = 'renderer-secret';
export const RENDERER_SECRET_READY = 'renderer-secret-ready';
const FILE_VAR = 'DEVORBIT_RENDERER_SECRET_FILE';
const ENV_VAR = 'DEVORBIT_RENDERER_SECRET';

/**
 * @param {{ proc?: { env: Record<string, string | undefined>, on: Function }, set: (secret: string) => void }} deps
 */
export function installRendererSecretChannel({ proc = process, set }) {
  delete proc.env[ENV_VAR];
  delete proc.env[FILE_VAR];
  let taken = false;
  const take = (secret) => {
    if (taken || typeof secret !== 'string' || !secret) return;
    taken = true;
    set(secret);
  };
  proc.on('message', (msg) => {
    if (msg && typeof msg === 'object' && msg.type === RENDERER_SECRET_MESSAGE) take(msg.secret);
  });
  proc.send?.({ type: RENDERER_SECRET_READY });
}
