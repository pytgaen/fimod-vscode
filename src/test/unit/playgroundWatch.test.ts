import * as assert from "assert";
import { materializeInlineScript } from "../../playgroundInline.js";
import {
  displayWatchArgs,
  materializedMoldSourceKey,
  stableWatchRequestKey,
  type PlaygroundWatchFiles,
} from "../../playgroundWatchPlan.js";

suite("materializeInlineScript", () => {
  test("wraps inline expressions as mold scripts", () => {
    assert.strictEqual(
      materializeInlineScript('data["name"].upper()'),
      'def transform(data, args, env, headers, pipeline, **_):\n    return data["name"].upper()',
    );
  });

  test("keeps full transform scripts as-is", () => {
    const script = "def transform(data, **_):\n    return data";
    assert.strictEqual(materializeInlineScript(script), script);
  });
});

suite("playground watch planning", () => {
  test("keeps inline script edits inside the same watch process key", () => {
    const firstFiles: PlaygroundWatchFiles = { input: "one", inlineScript: { content: "data" } };
    const secondFiles: PlaygroundWatchFiles = { input: "two", inlineScript: { content: 'data["name"]' } };

    const firstKey = stableWatchRequestKey(
      { inputFormat: "json", outputFormat: "json", expression: "data" },
      materializedMoldSourceKey(firstFiles),
    );
    const secondKey = stableWatchRequestKey(
      { inputFormat: "json", outputFormat: "json", expression: 'data["name"]' },
      materializedMoldSourceKey(secondFiles),
    );

    assert.strictEqual(firstKey, secondKey);
  });

  test("restarts when the local mold source path changes, not when only content changes", () => {
    const request = { inputFormat: "json", outputFormat: "json", mold: "/workspace/upper.py" };
    const firstKey = stableWatchRequestKey(
      request,
      materializedMoldSourceKey({
        input: "one",
        localMold: { sourcePath: "/workspace/upper.py", content: "def transform(data, **_): return data" },
      }),
    );
    const sameSourceKey = stableWatchRequestKey(
      request,
      materializedMoldSourceKey({
        input: "two",
        localMold: { sourcePath: "/workspace/upper.py", content: "def transform(data, **_): return data.upper()" },
      }),
    );
    const otherSourceKey = stableWatchRequestKey(
      { ...request, mold: "/workspace/lower.py" },
      materializedMoldSourceKey({
        input: "two",
        localMold: { sourcePath: "/workspace/lower.py", content: "def transform(data, **_): return data.lower()" },
      }),
    );

    assert.strictEqual(firstKey, sameSourceKey);
    assert.notStrictEqual(firstKey, otherSourceKey);
  });

  test("redacts transient watch paths in logged args", () => {
    const displayed = displayWatchArgs(
      [
        "shape",
        "-i",
        "/tmp/fimod-playground-123/input",
        "-m",
        "/tmp/fimod-playground-123/inline.py",
        "-o",
        "/tmp/fimod-playground-123/output",
        "--watch",
      ],
      "/tmp/fimod-playground-123",
      "/tmp/fimod-playground-123/inline.py",
      "<inline-script>",
    );

    assert.deepStrictEqual(displayed, [
      "shape",
      "-i",
      "<playground-input>",
      "-m",
      "<inline-script>",
      "-o",
      "<playground-output>",
      "--watch",
    ]);
  });
});
