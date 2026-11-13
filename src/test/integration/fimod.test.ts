import * as assert from "assert";
import * as vscode from "vscode";
import {
  parseStderr,
  listMolds,
  handleFimodError,
  invalidateMoldCache,
  extractErrorDetails,
  extractErrorSummary,
  formatFimodErrorMessage,
  invalidateFimodVersionGuard,
  runFimod,
  runFimodQuiet,
  getOutputChannel,
} from "../../fimod.js";
import type { FimodResult } from "../../fimod.js";

suiteSetup(async () => {
  const ext = vscode.extensions.getExtension("pytgaen.fimod-vscode");
  assert.ok(ext, "Extension not found");
  await ext.activate();
});

suite("parseStderr", () => {
  test("empty string returns []", () => {
    assert.deepStrictEqual(parseStderr(""), []);
  });

  test("whitespace-only returns []", () => {
    assert.deepStrictEqual(parseStderr("   \n  "), []);
  });

  test("parses [info] level", () => {
    assert.deepStrictEqual(parseStderr("[info] hello"), [{ level: "info", text: "hello" }]);
  });

  test("parses [warn] level", () => {
    assert.deepStrictEqual(parseStderr("[warn] be careful"), [{ level: "warn", text: "be careful" }]);
  });

  test("parses [error] level", () => {
    assert.deepStrictEqual(parseStderr("[error] something broke"), [{ level: "error", text: "something broke" }]);
  });

  test("parses [FAIL] level as fail", () => {
    assert.deepStrictEqual(parseStderr("[FAIL] fatal"), [{ level: "fail", text: "fatal" }]);
  });

  test("plain line becomes print level", () => {
    assert.deepStrictEqual(parseStderr("raw output"), [{ level: "print", text: "raw output" }]);
  });

  test("parses multiple lines", () => {
    const result = parseStderr("[info] step 1\n[FAIL] step 2\nplain");
    assert.strictEqual(result.length, 3);
    assert.strictEqual(result[0].level, "info");
    assert.strictEqual(result[1].level, "fail");
    assert.strictEqual(result[2].level, "print");
  });
});

suite("listMolds", () => {
  setup(() => {
    invalidateMoldCache();
  });

  test("returns array from fake binary", async () => {
    const molds = await listMolds();
    assert.ok(Array.isArray(molds), "listMolds should return an array");
    assert.ok(molds.length > 0, "Expected at least one mold from fake binary");
    const mold = molds[0];
    assert.strictEqual(typeof mold.name, "string");
  });

  test("returns empty array when binary fails", async () => {
    process.env.FAKE_FIMOD_MODE = "error";
    try {
      const molds = await listMolds();
      assert.deepStrictEqual(molds, []);
    } finally {
      delete process.env.FAKE_FIMOD_MODE;
    }
  });

  test("caches results on second call", async () => {
    const first = await listMolds();
    const second = await listMolds();
    assert.strictEqual(first, second, "Second call should return same array reference (cached)");
  });
});

suite("runFimod cancellation", () => {
  test("terminates an aborted fimod process", async () => {
    invalidateFimodVersionGuard();
    const warmup = await runFimod(["shape"], JSON.stringify({ value: "warmup" }));
    assert.strictEqual(warmup.exitCode, 0);

    const controller = new AbortController();
    const started = Date.now();
    const pending = runFimod(["shape"], JSON.stringify({ __delay_ms: 5_000 }), {
      signal: controller.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    controller.abort();

    const result = await pending;
    assert.strictEqual(result.cancelled, true);
    assert.strictEqual(result.exitCode, 130);
    assert.ok(Date.now() - started < 2_000, "The aborted fimod process should not wait for its normal completion");
  });
});

suite("handleFimodError", () => {
  const okResult: FimodResult = { stdout: "ok", stderr: "", exitCode: 0, messages: [] };
  const errResult: FimodResult = {
    stdout: "",
    stderr: "[FAIL] oops",
    exitCode: 1,
    messages: [{ level: "fail", text: "oops" }],
  };

  test("returns false when exitCode is 0", () => {
    assert.strictEqual(handleFimodError(okResult, "ctx"), false);
  });

  test("returns true when exitCode is non-zero", () => {
    assert.strictEqual(handleFimodError(errResult, "ctx"), true);
  });
});

suite("fimod error formatting", () => {
  test("preserves system errors separately from CLI stderr", async () => {
    const config = vscode.workspace.getConfiguration("fimod");
    const previous = config.inspect<string>("binaryPath")?.workspaceValue;
    try {
      await config.update("binaryPath", "/nonexistent/fimod-test-binary", vscode.ConfigurationTarget.Workspace);
      const result = await runFimodQuiet(["--version"]);
      assert.strictEqual(result.stderr, "");
      assert.match(result.processError ?? "", /ENOENT/);
      assert.match(extractErrorSummary(result), /ENOENT/);
      assert.match(extractErrorDetails(result), /ENOENT/);
    } finally {
      await config.update("binaryPath", previous, vscode.ConfigurationTarget.Workspace);
      invalidateFimodVersionGuard();
    }
  });

  test("includes both a process error and CLI diagnostics in details", () => {
    const result: FimodResult = {
      stdout: "",
      stderr: "CLI diagnostic",
      exitCode: 1,
      messages: [],
      processError: "stdout maxBuffer exceeded",
    };
    assert.strictEqual(extractErrorSummary(result), "stdout maxBuffer exceeded");
    assert.strictEqual(extractErrorDetails(result), "stdout maxBuffer exceeded\n\nCLI diagnostic");
  });

  test("logs registry listing failures instead of silently showing an empty tree", async () => {
    const { listSources, listMoldsForSource, invalidateRegistryCache } = await import("../../registry.js");
    const channel = getOutputChannel();
    const appendLine = channel.appendLine;
    const lines: string[] = [];
    channel.appendLine = (line) => {
      lines.push(line);
      appendLine.call(channel, line);
    };
    process.env.FAKE_FIMOD_MODE = "error";
    invalidateRegistryCache();
    try {
      assert.deepStrictEqual(await listSources(), []);
      assert.ok(lines.some((line) => line.includes("unknown command: registry")));
      assert.deepStrictEqual(await listMoldsForSource("test-source"), []);
      assert.ok(lines.some((line) => line.includes("something went wrong")));
    } finally {
      channel.appendLine = appendLine;
      delete process.env.FAKE_FIMOD_MODE;
      invalidateRegistryCache();
    }
  });
  const errResult: FimodResult = {
    stdout: "",
    stderr:
      '[FAIL] transform failed\nTraceback (most recent call last):\n  File "upper.py", line 4\nValueError: boom\n',
    exitCode: 1,
    messages: [
      { level: "fail", text: "transform failed" },
      { level: "print", text: "Traceback (most recent call last):" },
      { level: "print", text: '  File "upper.py", line 4' },
      { level: "print", text: "ValueError: boom" },
    ],
  };

  test("summary stays short and strips diagnostic prefix", () => {
    assert.strictEqual(extractErrorSummary(errResult), "transform failed");
    assert.strictEqual(
      formatFimodErrorMessage("Fimod transform failed", errResult),
      "Fimod transform failed: transform failed (exit 1).",
    );
  });

  test("details preserve traceback text", () => {
    const details = extractErrorDetails(errResult);
    assert.ok(details.includes("Traceback (most recent call last):"), details);
    assert.ok(details.includes("ValueError: boom"), details);
  });

  test("an [ERROR] message wins over an earlier [INFO] line", () => {
    const stderr = "[INFO] loading 3 rows\n[ERROR] input has no id column\n";
    const result: FimodResult = { stdout: "", stderr, exitCode: 1, messages: parseStderr(stderr) };
    assert.strictEqual(extractErrorSummary(result), "input has no id column");
  });

  test("an untagged CLI error reports its innermost cause", () => {
    const stderr =
      "Error: in step 1/1 (-e 'data[\"nmae\"]')\n\nCaused by:\n    Python error in mold:\n" +
      '    Traceback (most recent call last):\n      File "mold.py", line 2, in transform\n    KeyError: nmae\n';
    const result: FimodResult = { stdout: "", stderr, exitCode: 1, messages: parseStderr(stderr) };
    assert.strictEqual(
      formatFimodErrorMessage("Fimod transform failed", result),
      "Fimod transform failed: KeyError: nmae (exit 1).",
    );
  });
});

suite("listMolds registry field", () => {
  setup(() => invalidateMoldCache());

  test("reads the registry each mold comes from", async () => {
    const molds = await listMolds();
    assert.deepStrictEqual(
      molds.map((mold) => [mold.name, mold.registry]),
      [
        ["test-mold", "local"],
        ["shared", "primary"],
        ["shared", "secondary"],
      ],
    );
  });
});

suite("minimum version guard", () => {
  teardown(() => {
    delete process.env.FAKE_FIMOD_VERSION;
    invalidateFimodVersionGuard();
  });

  test("re-checks a rejected binary so an upgrade applies without reloading", async () => {
    invalidateFimodVersionGuard();
    process.env.FAKE_FIMOD_VERSION = "0.1.0";
    const rejected = await runFimodQuiet(["shape"], "{}");
    assert.strictEqual(rejected.exitCode, 126);

    process.env.FAKE_FIMOD_VERSION = "1.2.3";
    const accepted = await runFimodQuiet(["shape"], "{}");
    assert.strictEqual(accepted.exitCode, 0, accepted.stderr);
  });
});

suite("registry source priority", () => {
  test("sorts by priority and keeps sources without one last, in their order", async () => {
    const { sortSourcesByPriority } = await import("../../registry.js");
    const sources = [
      { name: "unset-1", kind: "local", location: "/a" },
      { name: "p99", kind: "github", location: "/b", priority: 99 },
      { name: "unset-2", kind: "local", location: "/c" },
      { name: "p10", kind: "github", location: "/d", priority: 10 },
    ];
    assert.deepStrictEqual(
      sortSourcesByPriority(sources).map((source) => source.name),
      ["p10", "p99", "unset-1", "unset-2"],
    );
  });
});
