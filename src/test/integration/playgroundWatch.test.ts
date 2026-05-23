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
function read(file) {
  if (!file) return "";
  try {
    return fs.readFileSync(file, "utf-8");
  } catch {
    return "";
  }
}
function emitIfChanged() {
  const payload = JSON.stringify({ pid: process.pid, input: read(inputPath), mold: read(moldPath) });
  if (payload === last) return;
  last = payload;
  fs.writeFileSync(outputPath, payload);
  run += 1;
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
    const runner = new PlaygroundWatchRunner();
    const results: WatchResult[] = [];
    const errors: string[] = [];

    try {
      await runner.startOrUpdate(
        { inputFormat: "json", outputFormat: "json", expression: "data" },
        { input: '{"name":"Ada"}', inlineScript: { content: "data" } },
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
        { inputFormat: "json", outputFormat: "json", expression: 'data["name"]' },
        { input: '{"name":"Grace"}', inlineScript: { content: 'data["name"]' } },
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
      assert.ok(second.mold.includes('return data["name"]'), second.mold);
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
});
