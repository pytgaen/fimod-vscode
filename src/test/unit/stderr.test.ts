import * as assert from "assert";
import { parseStderr, stderrCause } from "../../stderr.js";

// Samples captured from fimod 0.12.1.
const KEY_ERROR = [
  "Error: in step 1/1 (-e 'data[\"nmae\"]')",
  "",
  "Caused by:",
  "    Python error in mold:",
  "    Traceback (most recent call last):",
  '      File "mold.py", line 2, in transform',
  '        return data["nmae"]',
  "               ~~~~~~~~~~~~",
  "    KeyError: nmae",
  "",
].join("\n");

const ARG_ERROR = "Error: in step 1/1 (typed.py)\n\nCaused by:\n    arg error: threshold is required (expected int)\n";

suite("parseStderr", () => {
  test("recognises the upper-case levels fimod writes", () => {
    assert.deepStrictEqual(parseStderr("[INFO] loading 3 rows\n[ERROR] input has no id column\n"), [
      { level: "info", text: "loading 3 rows" },
      { level: "error", text: "input has no id column" },
    ]);
    assert.deepStrictEqual(parseStderr("[WARN] w\n[VERBOSE] v\n[TRACE] t"), [
      { level: "warn", text: "w" },
      { level: "verbose", text: "v" },
      { level: "trace", text: "t" },
    ]);
  });

  test("keeps accepting lower-case and FAIL prefixes", () => {
    assert.deepStrictEqual(parseStderr("[info] a\n[FAIL] b"), [
      { level: "info", text: "a" },
      { level: "fail", text: "b" },
    ]);
  });

  test("handles CRLF line endings", () => {
    assert.deepStrictEqual(parseStderr("[INFO] a\r\nplain\r\n"), [
      { level: "info", text: "a" },
      { level: "print", text: "plain" },
    ]);
  });
});

suite("stderrCause", () => {
  test("returns the Python exception at the end of a traceback", () => {
    assert.strictEqual(stderrCause(KEY_ERROR), "KeyError: nmae");
  });

  test("returns the innermost cause of an error chain", () => {
    assert.strictEqual(stderrCause(ARG_ERROR), "arg error: threshold is required (expected int)");
  });

  test("strips the Error: prefix of a single-line error", () => {
    assert.strictEqual(stderrCause("Error: Registry 'molds' not found.\n"), "Registry 'molds' not found.");
  });

  test("returns undefined for empty stderr", () => {
    assert.strictEqual(stderrCause(" \n\n"), undefined);
  });
});
