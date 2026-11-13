/** Replacement to apply to a textarea for a Tab or Shift+Tab key press. */
export interface TabEdit {
  start: number;
  end: number;
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

/**
 * Indent (Tab) or outdent (Shift+Tab) in a plain textarea, like a code editor.
 *
 * Tab with a selection inside one line replaces it with four spaces; a selection
 * spanning lines indents every line. Shift+Tab removes up to four spaces (or one
 * tab) from each line touched. Returns `undefined` when nothing changes.
 *
 * The function must stay self-contained: the Playground webview embeds its source.
 */
export function tabEdit(value: string, selStart: number, selEnd: number, outdent: boolean): TabEdit | undefined {
  const indent = "    ";
  const multiline = value.slice(selStart, selEnd).includes("\n");
  if (!outdent && !multiline) {
    const at = selStart + indent.length;
    return { start: selStart, end: selEnd, text: indent, selectionStart: at, selectionEnd: at };
  }

  const lineStart = value.lastIndexOf("\n", selStart - 1) + 1;
  // A selection ending at the start of a line does not include that line.
  const lastIndex = selEnd > selStart && value[selEnd - 1] === "\n" ? selEnd - 1 : selEnd;
  const nextBreak = value.indexOf("\n", lastIndex);
  const lineEnd = nextBreak === -1 ? value.length : nextBreak;
  const lines = value.slice(lineStart, lineEnd).split("\n");

  let removedFirst = 0;
  const changed = lines.map((line, index) => {
    if (!outdent) return line ? indent + line : line;
    const removed = line.startsWith("\t") ? 1 : (/^ {0,4}/.exec(line) as RegExpExecArray)[0].length;
    if (index === 0) removedFirst = removed;
    return line.slice(removed);
  });
  const text = changed.join("\n");
  if (text === value.slice(lineStart, lineEnd)) return undefined;

  if (!multiline) {
    const shift = (position: number) => Math.max(lineStart, position - removedFirst);
    return { start: lineStart, end: lineEnd, text, selectionStart: shift(selStart), selectionEnd: shift(selEnd) };
  }
  return { start: lineStart, end: lineEnd, text, selectionStart: lineStart, selectionEnd: lineStart + text.length };
}
