#!/usr/bin/env node
// A local model for hands-on checks with the real Claude Code and the real omp: answers the Anthropic
// Messages API with a fixed text and logs what each request carried, so a check can measure that a
// session's context is empty (one user message) or was kept. No account, no network, no cost.
// A message with `RUN<command>` makes the session run that command in its own shell first.
// Usage: node scripts/review/modell-stub.mjs <port> <log.jsonl> [answerDelayMs]
import fs from 'fs';
import http from 'http';

const [port, log, delay = '0'] = process.argv.slice(2);
if (!port || !log) {
  console.error('usage: modell-stub.mjs <port> <log.jsonl> [answerDelayMs]');
  process.exit(2);
}
const textOf = (content) =>
  typeof content === 'string' ? content : (content ?? []).map((c) => c.text ?? '').join('\n');

http
  .createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', async () => {
      if (req.method !== 'POST' || !req.url.includes('/messages')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{"data":[]}');
      }
      const body = JSON.parse(raw || '{}');
      if (req.url.includes('count_tokens')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{"input_tokens":10}');
      }
      const given = (body.messages ?? [])
        .filter((m) => m.role !== 'assistant') // hooks arrive as system messages
        .map((m) => textOf(m.content));
      const main = (body.tools ?? []).length > 0; // titles and summaries are asked without tools
      fs.appendFileSync(
        log,
        `${JSON.stringify({ at: Date.now(), agent: req.headers['user-agent'], main, tools: body.tools?.map((t) => t.name), messages: body.messages?.length, given })}\n`
      );
      await new Promise((resolve) => setTimeout(resolve, main ? Number(delay) : 0));
      // what came since the last answer: the question, and system messages of hooks after it
      const since = (body.messages ?? []).findLastIndex((m) => m.role === 'assistant') + 1;
      const asked = (body.messages ?? [])
        .slice(since)
        .map((m) => textOf(m.content))
        .join('\n');
      const shell = (body.tools ?? []).find((t) => /bash$/i.test(t.name));
      const command = /RUN<([^>]+)>/.exec(asked)?.[1];
      const say = /SAGE<([^>]+)>/.exec(asked)?.[1]; // an answer with this text in it
      const text = main ? [`Antwort ${given.length}`, say].filter(Boolean).join(' ') : 'Probe';
      const message = {
        id: `msg_${Date.now()}`,
        type: 'message',
        role: 'assistant',
        model: body.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 1 },
      };
      const stop = command && shell ? 'tool_use' : 'end_turn';
      if (!body.stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(
          JSON.stringify({ ...message, content: [{ type: 'text', text }], stop_reason: 'end_turn' })
        );
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (type, data) =>
        res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      send('message_start', { message });
      if (stop === 'tool_use') {
        const tool = { type: 'tool_use', id: `toolu_${Date.now()}`, name: shell.name, input: {} };
        send('content_block_start', { index: 0, content_block: tool });
        const input = JSON.stringify({
          command,
          // what the harness's schema requires besides the command
          ...Object.fromEntries(
            (shell.input_schema?.required ?? [])
              .filter((k) => k !== 'command')
              .map((k) => [k, 'Probe'])
          ),
        });
        send('content_block_delta', {
          index: 0,
          delta: { type: 'input_json_delta', partial_json: input },
        });
      } else {
        send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
        send('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
      }
      send('content_block_stop', { index: 0 });
      send('message_delta', {
        delta: { stop_reason: stop, stop_sequence: null },
        usage: { output_tokens: 3 },
      });
      send('message_stop', {});
      res.end();
    });
  })
  .listen(Number(port), '127.0.0.1', () => console.log(`model stub on :${port}`));
