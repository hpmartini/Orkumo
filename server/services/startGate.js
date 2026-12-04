import { execFile } from 'child_process';

/**
 * Start gate: a command every agent-requested Claude Code start must pass unless the Orkumo app itself asks for
 * it (`orkumo start`, POST /api/agents/dispatch, /api/orchestrator/panes, /api/orchestrator/start,
 * /api/agents/:id/respawn). Configured as argv in settings `agentView.startGate`, e.g.
 * `["/Users/me/.local/bin/mw", "quota", "claude"]` (mw's Claude quota gate: exit 0 = start, 3 = over plan, 4 =
 * quota unreadable). It measures the Claude quota only, so it asks only for Claude starts: omp (and any other
 * harness) starts freely. Exit 0 lets the start through; any other outcome refuses it, a command that cannot run
 * included (fail-closed). Starts from the Orkumo app (renderer secret) are the owner's own and never asked. No
 * gate configured: no check.
 */

const TIMEOUT_MS = 120_000;

/** Runs argv; resolves { code, out } (code null when it could not run or timed out). */
export function runGate(argv) {
  const { promise, resolve } = Promise.withResolvers();
  execFile(argv[0], argv.slice(1), { timeout: TIMEOUT_MS }, (error, stdout, stderr) => {
    const out = `${stderr ?? ''}\n${stdout ?? ''}`.trim().split('\n')[0] || error?.message || '';
    resolve({ code: error ? (typeof error.code === 'number' ? error.code : null) : 0, out });
  });
  return promise;
}

/** Harnesses that never draw on the Claude quota; any other (or a missing) harness is asked (fail-closed) */
export const FREE_HARNESSES = new Set(['omp', 'codex']);

/**
 * Why this start is refused ({ status, error, code, out }: the gate's exit code and first output
 * line for the blockade report), or null when it may start.
 * @param {{ ui: boolean, harness?: string }} caller - agentCaller(req) plus the harness the start runs
 * @param {{ startGate?: string[] | null }} settings - agent view settings
 * @param {(argv: string[]) => Promise<{ code: number | null, out: string }>} run
 */
export async function startGateRefusal(caller, settings, run = runGate) {
  const gate = settings?.startGate;
  if (caller.ui || FREE_HARNESSES.has(caller.harness) || !Array.isArray(gate) || gate.length === 0)
    return null;
  const { code, out } = await run(gate);
  if (code === 0) return null;
  return {
    status: 429,
    error: `Start refused by the start gate (${gate.join(' ')}, exit ${code ?? 'none'}): ${out || 'no reason given'}`,
    code,
    out,
  };
}
