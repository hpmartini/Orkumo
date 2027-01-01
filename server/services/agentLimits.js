// Opens a tail of a transcript for one pane; a POST only because of its body
const READS = new Set(['/api/agents/chat/view']);

/** True for a request that changes nothing: it does not count as an agent operation */
export function isAgentRead(req) {
  return req.method === 'GET' || (req.method === 'POST' && READS.has(req.path));
}
