/**
 * Start of an agent pane (`orkumo start`, "New orchestrator"): Claude Code runs as a held agent
 * pane (`openAgentPty`) whose transcript the UI view reads (chatService).
 */
import crypto from 'crypto';

/** Harnesses an agent pane starts (Claude Code only since 04.12.) */
export const PANE_HARNESSES = Object.freeze(['claude']);

const httpError = (status, message) => Object.assign(new Error(message), { status });

/** PTY command line of an agent pane: Claude Code with a known session id (its transcript name) */
export function paneAgentCommand({
  prompt,
  sessionId,
  name,
  model,
  permissionMode,
  remoteControl,
  settings,
}) {
  return {
    command: 'claude',
    args: [
      '--session-id',
      sessionId,
      ...(name ? ['--name', name] : []),
      ...(model ? ['--model', model] : []),
      ...(permissionMode ? ['--permission-mode', permissionMode] : []),
      // orchestrators only: reachable from the Claude app (the global setting is off)
      ...(remoteControl ? ['--remote-control', remoteControl] : []),
      // orchestrators only: the role profile (agentService.js ORCHESTRATOR_SETTINGS)
      ...(settings ? ['--settings', settings] : []),
      // `--` ends the options: a prompt like `--settings=…` stays the first message
      '--',
      prompt,
    ],
  };
}

/**
 * Starts an agent pane; its Claude Code session id is chosen here, so the transcript is known.
 * @param {{ prompt: string, harness: string, cwd: string, paneId: string, model?: string|null, permissionMode?: string|null,
 *   env?: object, pathPrefix?: string[] }} opts - paneId, env and pathPrefix: orchestrator
 *   panes (orchestratorService.js) name their pane and find the `orkumo` CLI on PATH
 * @param {{ openAgentPty: Function }} deps
 * @returns {Promise<{ paneId: string, harness: string, sessionId: string, cwd: string }>}
 */
export async function startPaneAgent(opts, deps) {
  if (!PANE_HARNESSES.includes(opts.harness)) {
    throw httpError(400, 'Agent panes run Claude Code');
  }
  const { paneId } = opts;
  const sessionId = crypto.randomUUID();
  const { command, args } = paneAgentCommand({ ...opts, sessionId });
  const result = await deps.openAgentPty(`agent-${paneId}-${Date.now()}`, opts.cwd, 100, 30, {
    command,
    args,
    detachOnClose: true,
    ...(opts.env ? { env: opts.env } : {}),
    ...(opts.pathPrefix ? { pathPrefix: opts.pathPrefix } : {}),
  });
  if (!result.success) throw httpError(500, result.error || 'The agent did not start');
  return { paneId, harness: opts.harness, sessionId, cwd: opts.cwd };
}
