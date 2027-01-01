#!/usr/bin/env node
// #415, the one local entry point for two user paths (docs/agents/feature-map.md):
//   befehl   a command ends after a transcript reset (/clear) while a background shell runs
//   ansicht  a chat pane keeps draft, selection and scroll place over every view switch, twice
// Each path also runs with a deliberately broken fixture, which has to fail. Synthetic data only.
// Prints the tested revision and the failed step. A missing prerequisite ends as FEHLT (exit 2),
// never as passed.
// Usage: PW=<playwright package> node scripts/review/regression.mjs [befehl|ansicht]
//   WEB=<vite build>  take this build instead of building one   OUT=<dir>  results (default: a temp dir)
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
process.chdir(root);
const PATHS = ['befehl', 'ansicht'];
const only = process.argv[2];
const out = path.resolve(
  process.env.OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'ork-regression-'))
);
fs.mkdirSync(out, { recursive: true });
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

const dirty = git('status', '--porcelain') ? ' + lokale Änderungen' : '';
console.log(`Revision ${git('rev-parse', 'HEAD')}${dirty}`);
console.log(`Ergebnisse ${out}`);

const stop = (word, step, why, code) => {
  console.log(`${word} ${step}: ${why}`);
  process.exit(code);
};
const done = (step, detail) => console.log(`BESTANDEN ${step}: ${detail}`);
const fail = (step, why) => stop('GESCHEITERT', step, why, 1);
const need = (ok, what) => ok || stop('FEHLT', 'Voraussetzung', what, 2);
const wants = (name) => !only || only === name;

need(!only || PATHS.includes(only), `Weg „${only}“ gibt es nicht (möglich: ${PATHS.join(', ')})`);
need(fs.existsSync('node_modules/vitest'), 'node_modules (bun install)');
if (wants('ansicht')) {
  try {
    const require = createRequire(import.meta.url);
    const browser = await require(process.env.PW || 'playwright').chromium.launch();
    await browser.close();
  } catch (e) {
    need(false, `PW=<Pfad zum Paket playwright> mit Chromium (${e.message.split('\n')[0]})`);
  }
  if (process.env.WEB)
    need(fs.existsSync(path.join(process.env.WEB, 'index.html')), `Build in ${process.env.WEB}`);
}

const run = (cmd, args, extra = {}) => {
  const r = spawnSync(cmd, args, {
    env: { ...process.env, ...extra },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: r.status, text: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};
const tail = (text) => `\n${text.slice(-2000)}`;

if (wants('befehl')) {
  const vitest = (label, broken) => {
    const file = path.join(out, `${label}.json`);
    fs.rmSync(file, { force: true });
    const r = run(
      process.execPath,
      [
        'node_modules/vitest/vitest.mjs',
        'run',
        'test/clearStatus.test.js',
        '--reporter=json',
        `--outputFile=${file}`,
      ],
      { REGRESSION_BREAK: broken ? 'clear' : '' }
    );
    if (!fs.existsSync(file)) fail(label, `kein Testergebnis${tail(r.text)}`);
    return JSON.parse(fs.readFileSync(file, 'utf8')).testResults.flatMap((t) => t.assertionResults);
  };
  const step = 'Befehlsende nach /clear';
  const good = vitest('befehl', false);
  if (!good.length) fail(step, 'kein Test ausgewählt');
  const open = good.filter((c) => c.status !== 'passed');
  if (open.length) fail(step, open.map((c) => `${c.title} (${c.status})`).join('; '));
  done(step, `${good.length} Fälle`);
  const bad = vitest('befehl-kaputt', true).filter((c) => c.status === 'failed');
  if (!bad.length) fail(`${step}, kaputte Fixture`, 'sie fällt nicht auf');
  done(`${step}, kaputte Fixture`, `fällt in ${bad.length} Fällen auf`);
}

if (wants('ansicht')) {
  let web = process.env.WEB;
  if (!web) {
    web = path.join(out, 'web');
    const r = run('bunx', ['vite', 'build', '--outDir', web, '--emptyOutDir'], {
      NODE_ENV: 'production',
    });
    if (r.code !== 0) fail('Build der Oberfläche', tail(r.text));
  }
  const view = (label, broken) => {
    const r = run('bash', ['scripts/review/ansicht.sh'], {
      WEB: web,
      OUT: out,
      LABEL: label,
      E2E: 'scripts/review/regression-ansicht.cjs',
      REGRESSION_BREAK: broken ? 'ansicht' : '',
    });
    fs.writeFileSync(path.join(out, `${label}.log`), r.text);
    const sum = /SUMME (\d+) geprüft, (\d+) fehlgeschlagen/.exec(r.text);
    if (!sum || sum[1] === '0') fail(label, `keine Prüfung gelaufen${tail(r.text)}`);
    return { ...r, count: Number(sum[1]), failed: Number(sum[2]) };
  };
  const step = 'Ansichtswechsel, zwei Läufe';
  const good = view('ansicht', false);
  if (good.code !== 0 || good.failed) {
    const lines = good.text.split('\n').filter((l) => l.startsWith('FAIL'));
    fail(step, `\n${lines.join('\n')}`);
  }
  done(step, `${good.count} Wechsel`);
  if (!view('ansicht-kaputt', true).failed)
    fail('Ansichtswechsel, kaputte Fixture', 'sie fällt nicht auf');
  done('Ansichtswechsel, kaputte Fixture', 'fällt auf');
}
console.log('FERTIG, alle gewählten Wege bestanden');
