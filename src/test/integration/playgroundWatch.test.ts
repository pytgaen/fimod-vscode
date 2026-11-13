import * as assert from "assert";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { PlaygroundWatchRunner } from "../../playgroundWatch.js";

interface WatchResult {
  pid: number;
  input: string;
  mold: string;
}

async function createFakeWatchBinary(): Promise<{ bin: string; dir: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fimod-watch-test-"));
  const bin = path.join(dir, "fimod-watch-fake.cjs");
  await fs.writeFile(
    bin,
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
function valueAfter(flag) {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}
const inputPath = valueAfter("-i");
const moldPath = valueAfter("-m");
const outputPath = valueAfter("-o");
let run = 0;
let last = "";
process.stderr.write("[watch] watching " + inputPath + "\\n");
function read(file) {
  if (!file) return "";
  try {
    return fs.readFileSync(file, "utf-8");
  } catch {
    return "";
  }
}
function emitIfChanged() {
  if (read(inputPath).includes("__die")) {
    for (let line = 1; line <= 120; line++) process.stderr.write("[ERROR] line " + line + "\\n");
    process.exit(1);
  }
  const payload = JSON.stringify({ pid: process.pid, input: read(inputPath), mold: read(moldPath) });
  if (payload === last) return;
  last = payload;
  fs.writeFileSync(outputPath, payload);
  run += 1;
  process.stderr.write("[INFO] message " + run + "\\n");
  process.stderr.write("[watch] run #" + run + " ok (" + run + "ms)\\n");
}
setTimeout(emitIfChanged, 25);
setInterval(emitIfChanged, 25);
process.on("SIGTERM", () => process.exit(0));
process.stdin.resume();
`,
    "utf-8",
  );
  await fs.chmod(bin, 0o755);
  return { bin, dir };
}

async function waitForResult(
  results: WatchResult[],
  errors: string[],
  count: number,
  timeoutMs = 2000,
): Promise<WatchResult> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (errors.length > 0) {
      throw new Error(errors.join("\n"));
    }
    if (results.length >= count) {
      return results[count - 1];
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for watch result #${count}. Results: ${JSON.stringify(results)}`);
}

async function waitForResultMatching(
  results: WatchResult[],
  errors: string[],
  predicate: (result: WatchResult) => boolean,
  timeoutMs = 2000,
): Promise<WatchResult> {
  const deadline = Date.now() + timeoutMs;
  let seen = 0;
  while (Date.now() < deadline) {
    if (errors.length > 0) {
      throw new Error(errors.join("\n"));
    }
    const match = results.slice(seen).find(predicate);
    if (match) {
      return match;
    }
    seen = results.length;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for matching watch result. Results: ${JSON.stringify(results)}`);
}

async function waitForProcessExit(pid: number, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`Watch process ${pid} was not terminated`);
}

async function waitForCondition(check: () => boolean, message: string, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(message);
}

suite("PlaygroundWatchRunner", () => {
  let originalBinaryPath: string | undefined;
  let fakeDir: string | undefined;

  setup(async () => {
    const fake = await createFakeWatchBinary();
    fakeDir = fake.dir;
    const cfg = vscode.workspace.getConfiguration("fimod");
    originalBinaryPath = cfg.get<string>("binaryPath");
    await cfg.update("binaryPath", fake.bin, vscode.ConfigurationTarget.Workspace);
  });

  teardown(async () => {
    const cfg = vscode.workspace.getConfiguration("fimod");
    await cfg.update("binaryPath", originalBinaryPath, vscode.ConfigurationTarget.Workspace);
    if (fakeDir) {
      await fs.rm(fakeDir, { recursive: true, force: true });
      fakeDir = undefined;
    }
  });

  test("updates inline script and input without restarting the watch process", async () => {
    const firstResults: WatchResult[] = [];
    const secondResults: WatchResult[] = [];
    const errors: string[] = [];
    let handoverActive = false;
    let firstResultCount = 0;
    const runner = new PlaygroundWatchRunner({
      writeFile: async (filePath, data, encoding) => {
        await fs.writeFile(filePath, data, encoding);
        if (handoverActive && path.basename(filePath) === "input") {
          await waitForCondition(
            () => firstResults.length > firstResultCount || secondResults.length > 0,
            "The watch process did not publish while the callback handover was blocked",
          );
        }
      },
    });

    try {
      await runner.startOrUpdate(
        { inputFormat: "json", outputFormat: "json", expression: "data" },
        { input: '{"name":"Ada"}', inlineScript: { content: "data" } },
        {
          onRunning: () => {},
          onResult: (output) => {
            firstResults.push(JSON.parse(output) as WatchResult);
          },
          onError: (message) => {
            errors.push(message);
          },
        },
      );
      const first = await waitForResult(firstResults, errors, 1);
      firstResultCount = firstResults.length;
      handoverActive = true;

      await runner.startOrUpdate(
        { inputFormat: "json", outputFormat: "json", expression: 'data["name"]' },
        { input: '{"name":"Grace"}', inlineScript: { content: 'data["name"]' } },
        {
          onRunning: () => {},
          onResult: (output) => {
            secondResults.push(JSON.parse(output) as WatchResult);
          },
          onError: (message) => {
            errors.push(message);
          },
        },
      );
      const second = await waitForResultMatching(
        secondResults,
        errors,
        (result) => result.pid === first.pid && result.input === '{"name":"Grace"}',
      );

      assert.strictEqual(second.pid, first.pid);
      assert.strictEqual(second.input, '{"name":"Grace"}');
      assert.ok(second.mold.includes('return data["name"]'), second.mold);
      assert.strictEqual(firstResults.length, firstResultCount, "The latest update leaked to obsolete callbacks");
    } finally {
      await runner.stop();
    }
  });

  test("passes the messages of each run, without watch status lines", async () => {
    const runner = new PlaygroundWatchRunner();
    const messages: string[][] = [];
    const errors: string[] = [];
    try {
      await runner.startOrUpdate(
        { inputFormat: "json", outputFormat: "json", expression: "data" },
        { input: '{"name":"Ada"}', inlineScript: { content: "data" } },
        {
          onRunning: () => {},
          onResult: (_output, _elapsed, runMessages) => {
            messages.push(runMessages ?? []);
          },
          onError: (message) => {
            errors.push(message);
          },
        },
      );
      await waitForCondition(() => messages.length > 0 || errors.length > 0, "No watch result");
      assert.deepStrictEqual(errors, []);
      assert.deepStrictEqual(messages[0], ["[INFO] message 1"]);
    } finally {
      await runner.stop();
    }
  });

  test("a stopped watch reports only its last stderr lines", async () => {
    const runner = new PlaygroundWatchRunner();
    const errors: string[] = [];
    try {
      await runner.startOrUpdate(
        { inputFormat: "json", outputFormat: "json", expression: "data" },
        { input: '{"__die": true}', inlineScript: { content: "data" } },
        {
          onRunning: () => {},
          onResult: () => {},
          onError: (message) => {
            errors.push(message);
          },
        },
      );
      await waitForCondition(() => errors.some((error) => error.startsWith("Fimod watch stopped")), "No stop error");
      const stopped = errors.find((error) => error.startsWith("Fimod watch stopped"))!;
      assert.ok(stopped.includes("[ERROR] line 120"), stopped);
      assert.ok(stopped.includes("[ERROR] line 71\n"), stopped);
      assert.ok(!stopped.includes("[ERROR] line 70\n"), "Lines older than the last 50 were kept");
    } finally {
      await runner.stop();
    }
  });

  test("updates buffered local mold content without restarting the watch process", async () => {
    const runner = new PlaygroundWatchRunner();
    const results: WatchResult[] = [];
    const errors: string[] = [];
    const sourcePath = path.join(os.tmpdir(), "upper.py");

    try {
      await runner.startOrUpdate(
        { inputFormat: "json", outputFormat: "json", mold: sourcePath },
        {
          input: '{"name":"Ada"}',
          localMold: { sourcePath, content: "def transform(data, **_):\n    return data" },
        },
        {
          onRunning: () => {},
          onResult: (output) => {
            results.push(JSON.parse(output) as WatchResult);
          },
          onError: (message) => {
            errors.push(message);
          },
        },
      );
      const first = await waitForResult(results, errors, 1);

      await runner.startOrUpdate(
        { inputFormat: "json", outputFormat: "json", mold: sourcePath },
        {
          input: '{"name":"Grace"}',
          localMold: { sourcePath, content: "def transform(data, **_):\n    return data['name']" },
        },
        {
          onRunning: () => {},
          onResult: (output) => {
            results.push(JSON.parse(output) as WatchResult);
          },
          onError: (message) => {
            errors.push(message);
          },
        },
      );
      const second = await waitForResultMatching(
        results,
        errors,
        (result) => result.pid === first.pid && result.input === '{"name":"Grace"}',
      );

      assert.strictEqual(second.pid, first.pid);
      assert.strictEqual(second.input, '{"name":"Grace"}');
      assert.ok(second.mold.includes("return data['name']"), second.mold);
    } finally {
      await runner.stop();
    }
  });

  test("keeps only the latest concurrent restart active", async () => {
    const runner = new PlaygroundWatchRunner();
    const results: WatchResult[] = [];
    const errors: string[] = [];
    const callbacks = {
      onRunning: () => {},
      onResult: (output: string) => {
        results.push(JSON.parse(output) as WatchResult);
      },
      onError: (message: string) => {
        errors.push(message);
      },
    };

    try {
      const first = runner.startOrUpdate(
        { inputFormat: "json", outputFormat: "json", expression: "data" },
        { input: '{"name":"stale"}', inlineScript: { content: "data" } },
        callbacks,
      );
      const second = runner.startOrUpdate(
        { inputFormat: "yaml", outputFormat: "json", expression: "data" },
        { input: '{"name":"latest"}', inlineScript: { content: "data" } },
        callbacks,
      );

      await Promise.all([first, second]);
      const result = await waitForResultMatching(results, errors, (item) => item.input === '{"name":"latest"}');
      assert.strictEqual(result.input, '{"name":"latest"}');
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.deepStrictEqual([...new Set(results.map((item) => item.input))], ['{"name":"latest"}']);
    } finally {
      await runner.stop();
    }
  });

  test("terminates an already-started watch when a newer restart is queued", async () => {
    const runner = new PlaygroundWatchRunner();
    const firstResults: WatchResult[] = [];
    const secondResults: WatchResult[] = [];
    const errors: string[] = [];
    let releaseFirstRunning!: () => void;
    const firstRunningGate = new Promise<void>((resolve) => {
      releaseFirstRunning = resolve;
    });

    try {
      const firstStart = runner.startOrUpdate(
        { inputFormat: "json", outputFormat: "json", expression: "data" },
        { input: '{"name":"first"}', inlineScript: { content: "data" } },
        {
          onRunning: () => firstRunningGate,
          onResult: (output) => {
            firstResults.push(JSON.parse(output) as WatchResult);
          },
          onError: (message) => {
            errors.push(message);
          },
        },
      );
      const firstResult = await waitForResult(firstResults, errors, 1);

      const secondStart = runner.startOrUpdate(
        { inputFormat: "yaml", outputFormat: "json", expression: "data" },
        { input: '{"name":"second"}', inlineScript: { content: "data" } },
        {
          onRunning: () => {},
          onResult: (output) => {
            secondResults.push(JSON.parse(output) as WatchResult);
          },
          onError: (message) => {
            errors.push(message);
          },
        },
      );
      releaseFirstRunning();
      await Promise.all([firstStart, secondStart]);

      const secondResult = await waitForResultMatching(
        secondResults,
        errors,
        (item) => item.input === '{"name":"second"}',
      );
      assert.notStrictEqual(secondResult.pid, firstResult.pid);
      await waitForProcessExit(firstResult.pid);
    } finally {
      releaseFirstRunning();
      await runner.stop();
    }
  });
});
