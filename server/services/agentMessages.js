/**
 * The messages an agent gets: the schemas they share and the routes that hand a message to the
 * delivery queue.
 *
 * The routes live in their own module so a test can mount them over a real queue (the pane route
 * also over a real probe and a real PTY, test/deliveryIntegration.test.js) without starting the
 * whole server.
 */
import { z } from 'zod';
import { hasRendererSecret } from './remoteAccess.js';

/**
 * Who sent a message and where it came from: the delivery queue keeps both with the message.
 * `from` is printed as it is by `orkumo queue`: one line, no control characters.
 */
export const messageSenderSchema = {
  from: z
    .string()
    .max(200)
    // eslint-disable-next-line no-control-regex
    .refine((t) => !/[\x00-\x1f\x7f]/.test(t), 'Sender must not contain control characters')
    .optional(),
  source: z.enum(['cli', 'ui', 'answer']).optional(),
  // 'info' wakes nobody: the message goes into the mailbox, not into the agent (agentMailbox.js)
  level: z.enum(['wake', 'info']).optional(),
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

/** The route of a reply to an agent session (a running background job goes through the queue) */
export const AGENT_REPLY_PATH = '/api/agents/:id/reply';

/**
 * Answers a request with the result of the delivery queue. A message the queue dropped at submit
 * (neither delivered nor queued) is an error: a 200 would tell the sender "sent" - the CLI, the
 * peek panel, the Status card - for a message that is lost.
 *
 * @param {object} res the response
 * @param {{ delivered: boolean, queued: boolean, reason?: string }} result the queue's answer
 */
export function respondDelivery(res, result) {
  if (!result.delivered && !result.queued) {
    return res
      .status(502)
      .json({ ...result, error: result.reason || 'The message was not delivered' });
  }
  return res.json(result);
}

/** The keys the peek panel sends into a dialog: a numbered choice, or a letter such as y / n */
const DIALOG_KEY = /^[1-9a-z]$/i;

/**
 * The source of a UI reply that names none. The keys of the peek panel (a numbered choice) and
 * the `!` shell lines answer a dialog and are never held
 * (briefings/2026-11-30-einzelzustellung.md §5). Every other reply is a plain UI message, which
 * the queue holds like any message - a free text is no answer: only an explicit `source: 'answer'`
 * goes into a dialog, a briefing typed there would answer the permission prompt (§4).
 *
 * @param {string} text the reply
 * @returns {'answer'|'ui'}
 */
export function replySource(text) {
  const typed = text.trim();
  return DIALOG_KEY.test(typed) || typed.startsWith('!') ? 'answer' : 'ui';
}

/**
 * A line that asks the receiver to act: a blocker (`BLOCKIERT:`, `<ID> blockiert:`), an abort, a
 * decision or a question (a line ending in `?`). Checked only to wake a note the sender marked
 * `--info` by mistake, never to keep back a message sent without the flag
 * (docs/konzept-nachrichtenzustellung.md, section 4).
 */
// BLOCKIERT/ABBRUCH in any case; the other markers only in capitals, so "Entscheidung: B gewählt" stays a note
const NEEDS_ACTION =
  /^\s*(?:(?:ENTSCHEIDUNG|FRAGE|AUFTRAG)\s*:|(?:[Bb][Ll][Oo][Cc][Kk][Ii][Ee][Rr][Tt]|[Aa][Bb][Bb][Rr][Uu][Cc][Hh])\s*:|\S+ blockiert:)|\?\s*$/m;

/** @param {string} text @returns {boolean} */
export const needsAction = (text) => NEEDS_ACTION.test(text);

/** At most this many notes are listed in one digest; the rest are named by count */
const DIGEST_MAX = 20;

/**
 * The info notes of `to` that no message it got has listed yet, as lines to append to a message
 * that wakes it: the target reads them in the turn it runs anyway, never in a turn of their own.
 * None in a dialog answer or a slash command, where extra text would change what is typed.
 *
 * @param {object} req the request (its text already tagged)
 * @param {object|undefined} mailbox
 * @param {{ id: string }} to the target
 * @returns {{ text: string, ids: string[] }|null}
 */
function digestFor(req, mailbox, to) {
  const { text, source } = req.body;
  if (!mailbox || source === 'answer' || replySource(text) === 'answer') return null;
  if (text.trimStart().startsWith('/')) return null;
  const notes = mailbox.list({ to: to.id, undigested: true }).reverse();
  if (!notes.length) return null;
  const shown = notes.slice(-DIGEST_MAX);
  const n = notes.length;
  const lines = shown.map(
    (m) =>
      `- ${m.id} · ${[m.from?.id, m.from?.name].filter(Boolean).join(' ') || 'unknown'} · ${m.status || 'unknown'} · ${String(m.preview).replace(/^\[/, '(')}`
  );
  if (n > shown.length) lines.unshift(`- ${n - shown.length} older: orkumo inbox --unread`);
  return {
    ids: notes.map((m) => m.id),
    text: `${text}\n\n[Orkumo: ${n} info note${n === 1 ? '' : 's'} since your last message, no action needed; full text: orkumo inbox read <id>]\n${lines.join('\n')}`,
  };
}

/**
 * Keeps a message of level 'info' in the mailbox instead of typing it: the target runs no turn
 * for it and its context does not grow (docs/konzept-nachrichtenzustellung.md, "Auslöse-Regel").
 * Answers the request and returns true; false for every other message, which goes on as before.
 *
 * @param {object} req the request
 * @param {object} res the response
 * @param {{ add: Function }|undefined} mailbox
 * @param {{ id: string, key: string }} to the target
 */
async function keptInMailbox(req, res, mailbox, to, describeSender, isOrchestrator) {
  if (req.body.level !== 'info' || !mailbox) return false;
  if (isOrchestrator && !(await isOrchestrator(to.id))) {
    // a worker gets no waking message that would carry its notes: it reads it after its turn
    req.escalated = 'not-orchestrator';
    return false;
  }
  if (needsAction(req.body.text)) {
    // a blocker or question sent as a note would wait unseen: it wakes the target instead
    req.escalated = 'needs-action';
    return false;
  }
  const from = req.body.from
    ? { id: req.body.from, ...(await describeSender?.(req.body.from)) }
    : null;
  const kept = mailbox.add({
    to,
    text: req.body.text,
    from,
    status: from?.status ?? null,
    durationMs: from?.durationMs ?? null,
    tokens: from?.tokens ?? null,
  });
  res.json({ id: kept.id, delivered: false, queued: false, kept: 'mailbox' });
  return true;
}

/** The answer names a note that woke its target because it asks for action (needsAction) */
const withEscalation = (req, result) =>
  req.escalated ? { ...result, escalated: req.escalated } : result;

/** Tells the host a message was accepted; what the host does with it never fails the request */
async function accepted(onAccepted, req) {
  try {
    await onAccepted?.(req);
  } catch (error) {
    console.warn('[messages] after an accepted message:', error.message);
  }
}

/**
 * The text a route submits: a peer message of an agent that works in a thread carries the tag line
 * of that thread (`tagPeerMessage`). Never a dialog answer - an explicit `source: 'answer'`, a
 * key of the peek panel or a `!` line - which goes into the dialog exactly as given. Call it
 * after the ending guard, so the guard reads what the sender typed.
 *
 * @param {object} req the request
 * @param {((req: object) => Promise<string>)|undefined} tagPeerMessage
 * @returns {Promise<string>}
 */
async function submittedText(req, tagPeerMessage) {
  const { text, source } = req.body;
  if (!tagPeerMessage || source === 'answer' || replySource(text) === 'answer') return text;
  return tagPeerMessage(req);
}

/**
 * The handler of the pane message route: the message goes into the delivery queue, which holds it
 * until the agent's turn ends, so the harness reads one message per turn instead of a block of
 * text (briefings/2026-11-30-einzelzustellung.md).
 *
 * @param {object} deps
 * @param {object} deps.queue the delivery queue
 * @param {(paneId: string) => boolean} deps.paneHasPty does the pane run an agent terminal the
 *   server can type into? (ptyService.paneHasAgentPty)
 * @param {(req: object, res: object, ctx: { paneId: string }) => Promise<boolean>} [deps.guardEnding]
 *   refuses the request when it would end the agent (an `/exit` or a `!` shell line)
 * @param {(req: object) => Promise<string>} [deps.tagPeerMessage] the text the route submits: a
 *   peer message of an agent that works in a thread carries the tag line of that thread, so the
 *   chat routes it there. The tag goes in after the guard (which reads the original) and before
 *   the submit; a dialog answer is never tagged
 * @param {(req: object) => Promise<void>} [deps.onAccepted] called once the message is delivered
 *   or held (the thread of a chat records its first request there); never fails the request
 * @param {(signal: { paneId: string, from: string|null }) => void} [deps.onUnreachable] an
 *   `orkumo send` (source 'cli') found no agent in the pane: a blockade (blockadeReports.js)
 * @param {object} [deps.mailbox] keeps a message of level 'info' without typing it (agentMailbox.js)
 * @param {(id: string) => Promise<object>} [deps.describeSender] name, status, duration and
 *   tokens of the sending agent, stored with an info message
 * @param {(id: string) => boolean|Promise<boolean>} [deps.isOrchestrator] only an orchestrator keeps info messages;
 *   to anyone else they are delivered like any message
 * @returns {(req: object, res: object) => Promise<void>}
 */
export function createPaneMessageHandler({
  queue,
  paneHasPty,
  guardEnding,
  tagPeerMessage,
  onAccepted,
  onUnreachable,
  mailbox,
  describeSender,
  isOrchestrator,
}) {
  return async (req, res) => {
    const to = { id: req.params.paneId, key: `pane:${req.params.paneId}` };
    if (await keptInMailbox(req, res, mailbox, to, describeSender, isOrchestrator)) return;
    if (guardEnding && (await guardEnding(req, res, { paneId: req.params.paneId }))) return;
    req.body.text = await submittedText(req, tagPeerMessage);
    // 404 only when the pane has no agent terminal at all: a pane whose agent is busy keeps the
    // message in the queue until its turn ends
    if (!paneHasPty(req.params.paneId)) {
      if (req.body.source === 'cli')
        onUnreachable?.({ paneId: req.params.paneId, from: req.body.from ?? null });
      return res.status(404).json({ error: 'No agent runs in this pane' });
    }
    const digest = digestFor(req, mailbox, to);
    if (digest) req.body.text = digest.text;
    const result = await queue.submit({ via: 'pane', paneId: req.params.paneId }, req.body.text, {
      source: req.body.source ?? 'ui',
      from: req.body.from ?? null,
    });
    if (result.delivered || result.queued) {
      // shortcut: a held message withdrawn or dropped later takes its digest along; the notes stay
      // readable with `orkumo inbox --unread`. Upgrade: mark in the queue's delivery callback.
      if (digest) mailbox.markDigested(digest.ids);
      await accepted(onAccepted, req);
    }
    respondDelivery(res, withEscalation(req, result));
  };
}

/**
 * The handler of the reply route. A background job with a live process gets its replies through
 * the delivery queue, one per turn; a key of the peek panel or a `!` shell line (replySource) is
 * an answer and goes into the dialog of the job at once, every other reply waits for its turn.
 * `mode: 'resume'`, a job without a process and every other session are handled by `replySession`,
 * as before the queue.
 *
 * @param {object} deps
 * @param {object} deps.queue the delivery queue
 * @param {(id: string) => Promise<object|null>} deps.liveJob the row of background job `id` while
 *   it has a live process, else null
 * @param {(id: string, text: string, options: { mode: string }) => Promise<object>} deps.replySession
 *   replies without the queue (agentService.replySession)
 * @param {(req: object, res: object, ctx: { ref: string }) => Promise<boolean>} [deps.guardEnding]
 *   refuses the request when it would end the agent (an `/exit` or a `!` shell line)
 * @param {(req: object) => Promise<string>} [deps.tagPeerMessage] as for the pane route: the
 *   queue and the resume path of `replySession` get the same tagged text
 * @param {(req: object) => Promise<void>} [deps.onAccepted] as for the pane route; also after a
 *   reply that `replySession` took
 * @param {(res: object, error: Error) => void} deps.sendError answers a failed request
 * @param {object} [deps.mailbox] as for the pane route
 * @param {(id: string) => Promise<object>} [deps.describeSender] as for the pane route
 * @param {(id: string) => boolean|Promise<boolean>} [deps.isOrchestrator] as for the pane route
 * @param {{ mark: Function, wait: Function }} [deps.confirm] the transcript receipt
 *   (deliveryConfirm.js) for a reply that `replySession` took: without it that reply is an error
 * @returns {(req: object, res: object) => Promise<void>}
 */
export function createReplyHandler({
  queue,
  liveJob,
  replySession,
  guardEnding,
  tagPeerMessage,
  onAccepted,
  sendError,
  mailbox,
  describeSender,
  confirm,
  isOrchestrator,
}) {
  return async (req, res) => {
    try {
      const to = { id: req.params.id, key: `job:${req.params.id}` };
      if (await keptInMailbox(req, res, mailbox, to, describeSender, isOrchestrator)) return;
      if (guardEnding && (await guardEnding(req, res, { ref: req.params.id }))) return;
      req.body.text = await submittedText(req, tagPeerMessage);
      const digest = digestFor(req, mailbox, to);
      if (digest) req.body.text = digest.text;
      const mode = req.body.mode || 'auto';
      const job = mode === 'resume' ? null : await liveJob(req.params.id);
      if (job) {
        const result = await queue.submit({ via: 'reply', id: req.params.id }, req.body.text, {
          source: req.body.source ?? replySource(req.body.text),
          from: req.body.from ?? null,
        });
        if (result.delivered || result.queued) {
          if (digest) mailbox.markDigested(digest.ids);
          await accepted(onAccepted, req);
        }
        respondDelivery(res, withEscalation(req, result));
        return;
      }
      // No queue here: a stopped job is resumed, and only its transcript proves the text arrived.
      // A job whose transcript cannot be found is answered as before (nothing to check against).
      const target = { via: 'reply', id: req.params.id };
      const marked = confirm ? await confirm.mark(target).catch(() => null) : null;
      const result = await replySession(req.params.id, req.body.text, { mode });
      if (marked && !/^\s*[!/]/.test(req.body.text)) {
        const outcome = await confirm.wait(target, marked, req.body.text, { ms: 60000 });
        if (outcome !== 'confirmed') {
          res.status(502).json({
            delivered: false,
            error: `Not delivered: ${req.params.id} has no process and its transcript does not show the message (${outcome})`,
          });
          return;
        }
        result.receipt = 'transcript';
      }
      if (digest) mailbox.markDigested(digest.ids);
      await accepted(onAccepted, req);
      res.json(withEscalation(req, result));
    } catch (error) {
      sendError(res, error);
    }
  };
}

/** The route that takes a held message back */
export const WITHDRAW_PATH = '/api/agents/delivery-queue/:id';

/**
 * Whether a withdraw request comes from the Orkumo app itself: the renderer secret (the bar of the
 * start gate). An Origin header, loopback or not, a pane header and any token an agent can read
 * are forged or copied by any local process and prove nothing. Agent self-withdraw stays off
 * until the server can attest the caller (peer pid -> pty holder -> pane): not built.
 *
 * @param {object} req
 * @returns {boolean}
 */
export const withdrawOwner = (req) => hasRendererSecret(req);

/**
 * The handler of the withdraw route: 200 withdrawn, 403 not the app (checked first, before any
 * lookup, so an id cannot be probed), 404 unknown id, 409 already delivered or in flight.
 *
 * @param {object} deps
 * @param {object} deps.queue the delivery queue
 * @param {(req: object) => boolean} deps.isOwner true for the app itself
 * @returns {(req: object, res: object) => Promise<void>}
 */
export function createWithdrawHandler({ queue, isOwner }) {
  return async (req, res) => {
    const result = await queue.withdraw(req.params.id, { by: isOwner(req) ? 'ui' : undefined });
    const code = result.ok ? 200 : { 'not-found': 404, forbidden: 403 }[result.state] || 409;
    res
      .status(code)
      .json(result.ok ? result : { ...result, error: `Not withdrawn: ${result.state}` });
  };
}
