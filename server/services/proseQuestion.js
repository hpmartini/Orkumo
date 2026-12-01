/**
 * The question an agent's last answer ends with (decision 3 of the threads/status redesign: a
 * question in the text counts as "waiting for you"). The rule is narrow on purpose: a false positive
 * is a row that waits for nobody. With the fenced code, block quotes, inline code, links and URLs
 * taken out, the last line that is left has to end with "?". Whatever the agent wrote after its
 * question (a statement, a list) makes it a remark, and a "?" inside code, a quote or a URL's query
 * string never counts.
 */

/** Longest question a row shows */
export const QUESTION_MAX_CHARS = 300;

const FENCE = /^\s*(`{3,}|~{3,})/;
const CLOSERS = /[?？][*_)\]]*$/;

/** The lines of `text` outside fenced code (a fence that never closes runs to the end) and block quotes */
function proseLines(text) {
  const lines = [];
  let fence = null;
  for (const line of text.split(/\r?\n/)) {
    const marker = FENCE.exec(line)?.[1];
    if (fence) {
      // closes with the same character, at least as long, nothing else on the line
      if (
        marker &&
        marker[0] === fence[0] &&
        marker.length >= fence.length &&
        line.trim() === marker
      )
        fence = null;
    } else if (marker) {
      fence = marker;
    } else if (!/^\s*>/.test(line)) {
      lines.push(line);
    }
  }
  return lines;
}

/** `line` without inline code, link targets and URLs: what is left decides whether it asks */
const bare = (line) =>
  line
    .replace(/(`+)[^`]*\1/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\b(?:https?|ftp):\/\/[^\s<>()]+|\bwww\.[^\s<>()]+/gi, '')
    .trim();

/** `line` as plain text for a row: link labels and code text stay, the markdown around them goes */
const readable = (line) =>
  line
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)/, '')
    .replace(/\*\*|__/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * The last sentence of `line`. Only ". ", "! " and "… " end one (two questions in a row stay
 * together), and not after a word of up to three characters: "z. B.", "Nr.", "ca." are abbreviations.
 */
function lastSentence(line) {
  let start = 0;
  for (const match of line.matchAll(/([.!…])["')\]»]*\s+(?=\S)/g)) {
    const word = /(\S+)$/.exec(line.slice(start, match.index))?.[1] ?? '';
    if (match[1] === '.' && word.length <= 3) continue;
    start = match.index + match[0].length;
  }
  return line.slice(start);
}

/** Keeps the end of a long question: that is where the asking is */
function clip(question) {
  if (question.length <= QUESTION_MAX_CHARS) return question;
  const tail = question.slice(question.length - (QUESTION_MAX_CHARS - 1));
  return `…${tail.replace(/^\S+\s+/, '')}`;
}

/**
 * The question `text` ends with as one sentence (at most QUESTION_MAX_CHARS), null when it does
 * not end with one.
 * @param {unknown} text the text of the final assistant message
 * @returns {string|null}
 */
export function proseQuestion(text) {
  if (typeof text !== 'string' || !/[?？]/.test(text)) return null;
  let last = null;
  for (const line of proseLines(text)) {
    const plain = bare(line);
    if (plain) last = { line, plain };
  }
  if (!last || !CLOSERS.test(last.plain)) return null;
  return clip(lastSentence(readable(last.line)));
}
