/** Line scan of JSONL transcripts, shared by the usage and the prompt-cache readers. */
export const NL = 10;

/**
 * Calls `fn` with each line of `buf` that contains one of `needles` (Buffers), parsed. Transcripts
 * are mostly tool output: finding the needle in the raw bytes spares decoding and parsing the rest.
 */
export function scanJsonLines(buf, needles, fn) {
  let pos = 0;
  const next = needles.map(() => -2); // per-needle next hit; -1 = none left
  while (pos < buf.length) {
    let hit = -1;
    needles.forEach((n, k) => {
      if (next[k] !== -1 && next[k] < pos) next[k] = buf.indexOf(n, pos);
      if (next[k] !== -1 && (hit === -1 || next[k] < hit)) hit = next[k];
    });
    if (hit === -1) return;
    const start = buf.lastIndexOf(NL, hit) + 1;
    let end = buf.indexOf(NL, hit);
    if (end === -1) end = buf.length;
    try {
      fn(JSON.parse(buf.toString('utf8', start, end)));
    } catch {
      /* malformed line - skip */
    }
    pos = end + 1;
  }
}
