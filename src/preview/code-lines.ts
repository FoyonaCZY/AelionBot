/**
 * Highlighted code as one HTML string per line. A highlight that spans lines (a block comment, a template string) is
 * closed at the end of each line and opened again on the next.
 */
export function highlightedLines(html: string) {
  const lines: string[] = [];
  let open: string[] = [],
    line = '';
  for (const part of html.split(/(<span[^>]*>|<\/span>|\n)/)) {
    if (part === '\n') {
      lines.push(line + '</span>'.repeat(open.length));
      line = open.join('');
    } else {
      line += part;
      if (part === '</span>') open = open.slice(0, -1);
      else if (part.startsWith('<span')) open = [...open, part];
    }
  }
  lines.push(line);
  return lines;
}
/** The objects and arrays of a JSON file that take more than one line: first line to last line, counted from 0. */
export function jsonFolds(code: string) {
  const folds = new Map<number, number>(),
    stack: number[] = [];
  let line = 0,
    quoted = false;
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === '\n') {
      line++;
      quoted = false;
    } else if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{' || c === '[') stack.push(line);
    else if (c === '}' || c === ']') {
      const from = stack.pop();
      // Of several that open on one line, the outermost folds.
      if (from !== undefined && line > from + 1) folds.set(from, Math.max(line, folds.get(from) || 0));
    }
  }
  return folds;
}
