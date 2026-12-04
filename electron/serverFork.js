/**
 * How main forks the server and hands it the renderer secret.
 *  - execArgv: main's own, minus inspector flags (a `--inspect` main would give the server, which holds
 *    the secret, an inspector too), plus `--disable-sigusr1` (SIGUSR1 would open one on 127.0.0.1:9229).
 *  - The secret goes over IPC only once the server says its listener is installed, so a cold ESM load
 *    cannot drop it; it is sent again if a server announces itself again.
 */
export const RENDERER_SECRET_READY = 'renderer-secret-ready';

export const serverExecArgv = (execArgv = []) => [
  ...execArgv.filter((a) => !/^--(inspect|debug)/.test(a)),
  '--disable-sigusr1',
];

export function sendSecretWhenReady(proc, secret) {
  proc.on('message', (msg) => {
    if (msg && typeof msg === 'object' && msg.type === RENDERER_SECRET_READY) {
      proc.send({ type: 'renderer-secret', secret });
    }
  });
}
