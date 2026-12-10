/**
 * ELECTRON_RUN_AS_NODE=1 makes Electron's binary a plain Node: an Orkumo started with it (open -a from an
 * agent shell, the updater's relaunch) runs no app and quits. It is read only when a process starts, so
 * the app and the server drop it from their own environment; children meant to run as Node (server fork,
 * PTY holders, scanner, the orkumo CLI) set it themselves.
 */
export const RUN_AS_NODE = 'ELECTRON_RUN_AS_NODE';

/** A copy of `vars` without the variable */
export function withoutRunAsNode(vars) {
  const rest = { ...vars };
  delete rest[RUN_AS_NODE];
  return rest;
}

/** Removes the variable from `vars` (process.env) in place */
export function dropRunAsNode(vars) {
  delete vars[RUN_AS_NODE];
}
