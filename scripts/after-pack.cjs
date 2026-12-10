/**
 * electron-builder afterPack hook: node-pty binaries, then Electron fuses.
 *
 * Fuses (baked into the packaged binary, so they run before signing):
 *  - EnableNodeCliInspectArguments off: SIGUSR1 / --inspect cannot open the main-process inspector,
 *    where any process of the same user could read the renderer secret.
 *  - EnableNodeOptionsEnvironmentVariable off: NODE_OPTIONS=--inspect does not either.
 *  - RunAsNode is left on: main forks the server with ELECTRON_RUN_AS_NODE.
 * Dev builds (`electron .`) are not packaged and keep the inspector.
 */
const path = require('path');
const fixNodePtyBinaries = require('./fix-node-pty-binaries.cjs');
const { installLauncher } = require('./mac-launcher.cjs');

function fuseTarget(context) {
  const { appOutDir, electronPlatformName, packager } = context;
  if (electronPlatformName === 'darwin') {
    return path.join(appOutDir, `${packager.appInfo.productFilename}.app`);
  }
  if (electronPlatformName === 'win32') {
    return path.join(appOutDir, `${packager.appInfo.productFilename}.exe`);
  }
  return path.join(appOutDir, packager.executableName);
}

async function applyFuses(context, deps = {}) {
  const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');
  const flip = deps.flipFuses ?? flipFuses;
  await flip(fuseTarget(context), {
    version: FuseVersion.V1,
    ...(context.electronPlatformName === 'darwin' ? { resetAdHocDarwinSignature: true } : {}),
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  });
}

async function afterPack(context, deps = {}) {
  await (deps.fixNodePtyBinaries ?? fixNodePtyBinaries)(context);
  // Before the fuses: their ad-hoc re-sign must cover the launcher too
  if (context.electronPlatformName === 'darwin') {
    (deps.installLauncher ?? installLauncher)(fuseTarget(context), context.packager.appInfo.productFilename);
  }
  await applyFuses(context, deps);
}

module.exports = afterPack;
module.exports.afterPack = afterPack;
module.exports.applyFuses = applyFuses;
