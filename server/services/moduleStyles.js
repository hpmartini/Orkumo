/**
 * Stylesheet for module UIs: they use the host's Tailwind classes, but the host's build cannot know
 * which ones. It holds the host's own classes too, since order decides in CSS: a second sheet with
 * module classes only would put a plain `.flex` after the host's `.md:hidden`.
 */
import path from 'path';
import { fileURLToPath } from 'url';
import { Worker } from 'worker_threads';

// beside this file, in the source tree and in dist-server/ (scripts/bundle-server.js)
const workerScript = () =>
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'moduleStylesWorker.js');

/**
 * Compiles in a worker thread: it takes about a second, which would stall every request and stream.
 * @param {string} hostRoot directory with the host's sources or its `dist/`
 * @param {string[]} uiFiles absolute paths of the modules' ui.js
 * @returns {Promise<string>} CSS
 */
export function compileModuleStyles(hostRoot, uiFiles) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerScript(), { workerData: { hostRoot, uiFiles }, execArgv: [] });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error(`style worker exited with ${code}`)));
  });
}
