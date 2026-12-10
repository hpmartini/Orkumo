/**
 * Puts the launcher (scripts/mac-launcher.c) in front of the packaged macOS app: the Electron binary
 * Contents/MacOS/<exe> moves to <exe>-app, the launcher takes its name and stays CFBundleExecutable.
 * process.execPath of the running app is then the real binary, so server fork and PTY holders bypass the launcher.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const REAL_SUFFIX = '-app';
const SOURCE = path.join(__dirname, 'mac-launcher.c');

function installLauncher(appPath, exe, { compile = execFileSync } = {}) {
  const macos = path.join(appPath, 'Contents', 'MacOS');
  const launcher = path.join(macos, exe);
  fs.renameSync(launcher, `${launcher}${REAL_SUFFIX}`);
  compile('clang', ['-O2', '-arch', 'arm64', '-arch', 'x86_64', '-o', launcher, SOURCE], { stdio: 'inherit' });
}

module.exports = { installLauncher, REAL_SUFFIX };
