/**
 * How main forks the server and hands it the renderer secret.
 *  - execArgv: main's own, minus inspector flags (a `--inspect` main would give the server, which holds
 *    the secret, an inspector too), plus `--disable-sigusr1` (SIGUSR1 would open one on 127.0.0.1:9229).
 *  - The secret goes over IPC only once the server says its listener is installed, so a cold ESM load
 *    cannot drop it. Only the first ready message is answered, so a later one cannot ask for it again.
 *  - NODE_OPTIONS is dropped from the fork env (it could carry `--inspect` past execArgv).
 */
export const RENDERER_SECRET_READY = 'renderer-secret-ready';

export const serverExecArgv = (execArgv = []) => {
  const kept = [];
  for (let i = 0; i < execArgv.length; i++) {
    const a = execArgv[i];
    if (!/^--(inspect|debug)/.test(a)) kept.push(a);
    else if (/^--(inspect|debug)-port$/.test(a)) i++; // value given as the next argument
  }
  return [...kept, '--disable-sigusr1'];
};

export const serverForkEnv = (env) => {
  const rest = { ...env };
  delete rest.NODE_OPTIONS;
  return rest;
};

export function sendSecretWhenReady(proc, secret) {
  let sent = false;
  proc.on('message', (msg) => {
    if (sent || !msg || typeof msg !== 'object' || msg.type !== RENDERER_SECRET_READY) return;
    sent = true;
    proc.send({ type: 'renderer-secret', secret });
  });
}
