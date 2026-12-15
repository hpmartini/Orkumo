#!/usr/bin/env node
/**
 * Bundle the server with all its dependencies for Electron packaging.
 * Native modules (node-pty, pidusage) are kept external as they need
 * to be loaded from the unpacked asar.
 */

import * as esbuild from 'esbuild';
import { cpSync, existsSync, mkdirSync } from 'fs';
import path from 'path';

const outdir = path.resolve('dist-server');

// Ensure output directory exists
if (!existsSync(outdir)) {
  mkdirSync(outdir, { recursive: true });
}

async function bundle() {
  try {
    const result = await esbuild.build({
      // ptyHolder runs as its own process next to index.js (server/services/heldPty.js)
      entryPoints: {
        index: 'server/index.js',
        ptyHolder: 'server/services/ptyHolder.js',
        // the project scan runs per root in this child (server/services/scannerService.js runScanJob)
        scanWorker: 'server/services/scanWorker.js',
        // worker thread of config/lagWatchdog.js
        lagWatchdogWorker: 'config/lagWatchdogWorker.js',
        // worker thread of server/services/moduleStyles.js
        moduleStylesWorker: 'server/services/moduleStylesWorker.js',
      },
      bundle: true,
      platform: 'node',
      target: 'node20',
      format: 'esm',
      outdir,
      // Only keep native modules external - they'll be loaded from app.asar.unpacked
      external: ['node-pty', 'pidusage'],
      // Better debugging
      sourcemap: true,
      // Minify for smaller size
      minify: true,
      // Keep names for better stack traces
      keepNames: true,
      // Handle __dirname/__filename in ESM
      define: {
        'import.meta.url': 'import.meta.url',
      },
      banner: {
        js: `
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { dirname } from 'path';
const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
`.trim(),
      },
    });

    // Orchestrator workspace templates and the `orkumo` CLI are copied at runtime, not imported
    // (orchestratorService.js templatesDir looks next to the bundle)
    cpSync('server/orchestrator', path.join(outdir, 'orchestrator'), { recursive: true });

    console.log('Server bundled successfully!');
    console.log(`Output: ${path.join(outdir, 'index.js')}, ${path.join(outdir, 'ptyHolder.js')}`);

    if (result.warnings.length > 0) {
      console.log('Warnings:', result.warnings);
    }
  } catch (error) {
    console.error('Bundle failed:', error);
    process.exit(1);
  }
}

bundle();
