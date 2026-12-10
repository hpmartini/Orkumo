/**
 * App entry (package.json "main"), before anything imports 'electron'. Started with ELECTRON_RUN_AS_NODE
 * set, Electron's binary runs this file as plain Node (no `process.type`): the app is started again
 * without the variable and this process follows its exit. As the app, the variable is dropped so no
 * child (restart, updater, server) inherits it. See config/runAsNode.js.
 */
import { spawn } from 'child_process';
import { RUN_AS_NODE, dropRunAsNode, withoutRunAsNode } from '../config/runAsNode.js';

if (process.env[RUN_AS_NODE] && process.versions.electron && !process.type) {
  const app = spawn(process.execPath, process.argv.slice(1), {
    env: withoutRunAsNode(process.env),
    stdio: 'inherit',
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => app.kill(signal));
  app.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
} else {
  dropRunAsNode(process.env);
  await import('./main.js');
}
