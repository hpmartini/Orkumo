/**
 * The messages an agent gets: the schemas they share and the route that hands a message to the
 * delivery queue.
 *
 * The route lives in its own module so a test can mount it over a real queue, a real probe and a
 * real PTY (test/deliveryIntegration.test.js) without starting the whole server.
 */
import { z } from 'zod';

/** Who sent a message and where it came from: the delivery queue keeps both with the message */
export const messageSenderSchema = {
  from: z.string().max(200).optional(),
  source: z.enum(['cli', 'ui', 'answer']).optional(),
};

/**
 * Text typed into an agent: no control characters besides tab / newline: an ESC would end the
 * bracketed paste and send raw keys (Claude Code's `!` bash mode, Shift+Tab permission mode)
 */
export const typedTextSchema = (max) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    // eslint-disable-next-line no-control-regex
    .refine((t) => !/[\x00-\x08\x0b-\x1f\x7f]/.test(t), 'Text must not contain control characters');

/** The route of a message for the agent of a pane */
export const PANE_MESSAGE_PATH = '/api/agents/panes/:paneId/message';

/**
 * The handler of the pane message route: the message goes into the delivery queue, which holds it
 * until the agent's turn ends, so the harness reads one message per turn instead of a block of
 * text (briefings/2026-11-30-einzelzustellung.md).
 *
 * @param {object} deps
 * @param {object} deps.queue the delivery queue
 * @param {(paneId: string) => boolean} deps.paneHasPty does the pane run an agent terminal?
 * @param {(req: object, res: object, ctx: { paneId: string }) => Promise<boolean>} [deps.guardEnding]
 *   refuses the request when it would end the agent (an `/exit` or a `!` shell line)
 * @returns {(req: object, res: object) => Promise<void>}
 */
export function createPaneMessageHandler({ queue, paneHasPty, guardEnding }) {
  return async (req, res) => {
    if (guardEnding && (await guardEnding(req, res, { paneId: req.params.paneId }))) return;
    // 404 only when the pane has no agent terminal at all: a pane whose agent is busy keeps the
    // message in the queue until its turn ends
    if (!paneHasPty(req.params.paneId))
      return res.status(404).json({ error: 'No agent runs in this pane' });
    res.json(
      await queue.submit({ via: 'pane', paneId: req.params.paneId }, req.body.text, {
        source: req.body.source ?? 'ui',
        from: req.body.from ?? null,
      })
    );
  };
}
