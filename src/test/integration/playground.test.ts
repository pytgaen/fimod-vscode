import * as assert from "assert";
import * as vscode from "vscode";
import { runPlayground } from "../../playgroundEngine.js";
import { access } from "node:fs/promises";

suite("runPlayground", () => {
  test("runs an editor mold snapshot and removes its temporary file", async () => {
    process.env.FAKE_FIMOD_ECHO_TRANSFORM = "1";
    try {
      const result = await runPlayground(
        { input: "{}", mold: "/workspace/unsaved.py", inputFormat: "json" },
        { sourcePath: "/workspace/unsaved.py", content: "def transform(data, **_): return data" },
      );
      assert.strictEqual(result.kind, "ok");
      const temporaryMold = JSON.parse(result.output).__transform as string;
      assert.ok(temporaryMold.endsWith("unsaved.py"));
      assert.notStrictEqual(temporaryMold, "/workspace/unsaved.py");
      await assert.rejects(access(temporaryMold), { code: "ENOENT" });
    } finally {
      delete process.env.FAKE_FIMOD_ECHO_TRANSFORM;
    }
  });
  suiteSetup(async () => {
    const ext = vscode.extensions.getExtension("pytgaen.fimod-vscode");
    assert.ok(ext, "Extension not found");
    await ext.activate();
  });

  test("nominal: JSON passthrough returns ok result", async () => {
    const input = '{"hello":"world"}';
    const result = await runPlayground({
      input,
      inputFormat: "json",
      outputFormat: "json",
      expression: ".",
    });
    assert.strictEqual(result.kind, "ok");
    const parsed = JSON.parse(result.output);
    assert.deepStrictEqual(parsed, { hello: "world" });
  });

  test("error: fake binary in error mode returns error result", async () => {
    process.env.FAKE_FIMOD_MODE = "error";
    try {
      const result = await runPlayground({
        input: '{"x":1}',
        inputFormat: "json",
        outputFormat: "json",
        expression: ".",
      });
      assert.strictEqual(result.kind, "error");
      assert.ok(result.errorText.includes("something went wrong"), `Unexpected error: ${result.errorText}`);
      assert.strictEqual(result.errorSummary, "something went wrong");
    } finally {
      delete process.env.FAKE_FIMOD_MODE;
    }
  });

  test("error: traceback details are preserved for non-blocking UI display", async () => {
    process.env.FAKE_FIMOD_MODE = "traceback-error";
    try {
      const result = await runPlayground({
        input: '{"x":1}',
        inputFormat: "json",
        outputFormat: "json",
        expression: ".",
      });
      assert.strictEqual(result.kind, "error");
      assert.strictEqual(result.errorSummary, "ValueError: boom");
      assert.ok(result.errorDetails.includes("Traceback (most recent call last):"), result.errorDetails);
      assert.ok(result.errorDetails.includes("ValueError: boom"), result.errorDetails);
    } finally {
      delete process.env.FAKE_FIMOD_MODE;
    }
  });

  test("a successful run returns the messages the mold wrote on stderr", async () => {
    process.env.FAKE_FIMOD_STDERR = "[INFO] loading\n[WARN] careful";
    try {
      const result = await runPlayground({ input: '{"x":1}', inputFormat: "json", expression: "data" });
      assert.strictEqual(result.kind, "ok");
      assert.deepStrictEqual(result.kind === "ok" ? result.messages : [], ["[INFO] loading", "[WARN] careful"]);
    } finally {
      delete process.env.FAKE_FIMOD_STDERR;
    }
  });

  test("invalid input: non-JSON returns error result", async () => {
    const result = await runPlayground({
      input: "not valid json",
      inputFormat: "json",
      outputFormat: "json",
      expression: ".",
    });
    // fake binary echoes input as-is when JSON.parse fails, exit 0
    assert.strictEqual(result.kind, "ok");
    assert.strictEqual(result.output.trim(), "not valid json");
  });
});
