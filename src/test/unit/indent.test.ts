import * as assert from "assert";
import { dedentSelection, reindentOutput } from "../../indent.js";

suite("selection indentation", () => {
  test("removes and restores the indentation of whole selected lines", () => {
    const selected = "    image: nginx:1.25\n    replicas: 2\n";
    const dedented = dedentSelection(selected, "");
    assert.ok(dedented);
    assert.strictEqual(dedented.text, "image: nginx:1.25\nreplicas: 2\n");
    assert.strictEqual(
      reindentOutput("image: nginx:1.25\nreplicas: 3\n", dedented),
      "    image: nginx:1.25\n    replicas: 3\n",
    );
  });

  test("keeps relative indentation and blank lines", () => {
    const dedented = dedentSelection("  a:\n    b: 1\n\n  c: 2", "");
    assert.ok(dedented);
    assert.strictEqual(dedented.text, "a:\n  b: 1\n\nc: 2");
    assert.strictEqual(reindentOutput("a:\n  b: 2\n\nc: 2", dedented), "  a:\n    b: 2\n\n  c: 2");
  });

  test("handles a selection that starts inside the indentation", () => {
    // The first two spaces stay in the document, before the replaced range.
    const dedented = dedentSelection('{\n    "a": 1\n  }', "  ");
    assert.ok(dedented);
    assert.strictEqual(dedented.text, '{\n  "a": 1\n}');
    assert.strictEqual(reindentOutput('{\n  "a": 2\n}', dedented), '{\n    "a": 2\n  }');
  });

  test("preserves CRLF line endings", () => {
    const dedented = dedentSelection("  a: 1\r\n  b: 2\r\n", "");
    assert.ok(dedented);
    assert.strictEqual(dedented.text, "a: 1\r\nb: 2\r\n");
    assert.strictEqual(reindentOutput("a: 1\nb: 3\n", dedented), "  a: 1\r\n  b: 3\r\n");
  });

  test("does nothing without indentation or after text on the first line", () => {
    assert.strictEqual(dedentSelection("a: 1\nb: 2", ""), undefined);
    assert.strictEqual(dedentSelection('{"a": 1}', '  "inner": '), undefined);
    assert.strictEqual(dedentSelection("   \n", ""), undefined);
  });
});
