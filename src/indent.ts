/**
 * Keep the indentation of a selection that Shape transforms.
 *
 * fimod parses and writes whole documents from column 0, so a block selected
 * inside a larger file (a nested YAML mapping, an object inside a JSON array)
 * would come back unindented. The common indentation is removed before the
 * transform and put back on the result.
 */

export interface DedentedSelection {
  /** Selection text without its common indentation, as sent to fimod. */
  text: string;
  /** Indentation removed from every line. */
  indent: string;
  /** Characters of the first line before the selection start, already in the document. */
  prefixLength: number;
  eol: string;
}

function leadingWhitespace(line: string): string {
  return /^[ \t]*/.exec(line)?.[0] ?? "";
}

function commonPrefix(a: string, b: string): string {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return a.slice(0, i);
}

/**
 * Remove the common indentation of a selection.
 *
 * `linePrefix` is the text of the selection's first line before the selection
 * start. Returns `undefined` when there is nothing to keep: no indentation, or a
 * selection that starts after non-blank text on its line.
 */
export function dedentSelection(selected: string, linePrefix: string): DedentedSelection | undefined {
  if (!/^[ \t]*$/.test(linePrefix)) return undefined;
  const eol = selected.includes("\r\n") ? "\r\n" : "\n";
  const lines = (linePrefix + selected).split(/\r?\n/);
  const indented = lines.filter((line) => line.trim() !== "").map(leadingWhitespace);
  if (indented.length === 0) return undefined;
  const indent = indented.reduce(commonPrefix);
  if (!indent) return undefined;
  const text = lines.map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line.trimStart())).join(eol);
  return { text, indent, prefixLength: linePrefix.length, eol };
}

/** Put the removed indentation back on a transform result. */
export function reindentOutput(output: string, selection: DedentedSelection): string {
  const lines = output.split(/\r?\n/).map((line) => (line ? selection.indent + line : line));
  const cut = Math.min(selection.prefixLength, selection.indent.length);
  lines[0] = lines[0].slice(Math.min(cut, leadingWhitespace(lines[0]).length));
  return lines.join(selection.eol);
}
