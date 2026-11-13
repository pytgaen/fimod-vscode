import * as assert from "assert";
import { tabEdit, type TabEdit } from "../../textareaKeys.js";

function apply(value: string, edit: TabEdit | undefined): { value: string; selection: [number, number] } | undefined {
  if (!edit) return undefined;
  return {
    value: value.slice(0, edit.start) + edit.text + value.slice(edit.end),
    selection: [edit.selectionStart, edit.selectionEnd],
  };
}

suite("textarea Tab handling", () => {
  test("Tab inserts four spaces at the cursor", () => {
    assert.deepStrictEqual(apply("ab", tabEdit("ab", 1, 1, false)), { value: "a    b", selection: [5, 5] });
  });

  test("Tab replaces a selection inside one line", () => {
    assert.deepStrictEqual(apply("abcd", tabEdit("abcd", 1, 3, false)), { value: "a    d", selection: [5, 5] });
  });

  test("Tab indents every line of a multi-line selection, skipping empty lines", () => {
    const value = "def f():\nreturn 1\n\nx = 2";
    assert.deepStrictEqual(apply(value, tabEdit(value, 2, value.length, false)), {
      value: "    def f():\n    return 1\n\n    x = 2",
      selection: [0, 36],
    });
  });

  test("a selection ending at the start of a line leaves that line alone", () => {
    const value = "a\nb\nc";
    assert.deepStrictEqual(apply(value, tabEdit(value, 0, 4, false)), { value: "    a\n    b\nc", selection: [0, 11] });
  });

  test("Shift+Tab removes up to four spaces and moves the cursor with the text", () => {
    const value = "x\n      return 1";
    assert.deepStrictEqual(apply(value, tabEdit(value, 10, 10, true)), { value: "x\n  return 1", selection: [6, 6] });
  });

  test("Shift+Tab removes one tab and outdents a block", () => {
    const value = "\ta\n    b\n  c";
    assert.deepStrictEqual(apply(value, tabEdit(value, 0, value.length, true)), {
      value: "a\nb\nc",
      selection: [0, 5],
    });
  });

  test("Shift+Tab never moves the cursor before the start of its line", () => {
    const value = "  abc";
    assert.deepStrictEqual(apply(value, tabEdit(value, 1, 1, true)), { value: "abc", selection: [0, 0] });
  });

  test("Shift+Tab on a line without indentation does nothing", () => {
    assert.strictEqual(tabEdit("abc", 1, 1, true), undefined);
  });
});
