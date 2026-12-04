/**
 * The question an omp ask asks: the ask tool takes one html form with the questions (omp 19.3.0)
 * and the tool call holds the whole form. The first question of it is what the user is asked first.
 */

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** The text of an html fragment: no tags, entities read */
const textOf = (html) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (match, code) => {
      if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? match;
      const number = code[1] === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(number) ? String.fromCodePoint(number) : match;
    })
    .replace(/\s+/g, ' ')
    .trim();

/** The value of an attribute of a tag, null when it has none */
const attributeOf = (attributes, key) => {
  const match = new RegExp(`\\b${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(
    attributes
  );
  if (!match) return null;
  return match[1] ?? match[2] ?? match[3] ?? null;
};

/**
 * The first question of an ask form: the label of its first field, the legend of the fieldset it is
 * in or, when it has neither, its name. A radio or a checkbox asks through the legend of its
 * fieldset: the label around it names its option, not the question.
 */
export function askQuestion(html) {
  if (typeof html !== 'string') return null;
  const control = /<(input|select|textarea)\b([^>]*)>/i.exec(html);
  if (!control) return null;
  const kind = (attributeOf(control[2], 'type') ?? '').toLowerCase();
  const choice = kind === 'radio' || kind === 'checkbox';
  const before = html.slice(0, control.index);
  if (!choice) {
    // the label around the control names the field
    const start = before.lastIndexOf('<label');
    const rest = html.slice(control.index + control[0].length);
    const end = rest.indexOf('</label>');
    if (start >= 0 && end >= 0) {
      const text = textOf(html.slice(start, control.index + control[0].length + end));
      if (text) return text;
    }
  }
  // the legend of the fieldset the control is in
  const legend = /<legend\b[^>]*>([\s\S]*?)<\/legend>/gi;
  let last = null;
  for (let match = legend.exec(before); match; match = legend.exec(before)) last = match;
  if (last) {
    const text = textOf(last[1]);
    if (text) return text;
  }
  return attributeOf(control[2], 'name');
}
