import * as assert from "node:assert";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";

import {
  extractErrorSummary,
  getVersion,
  invalidateFimodVersionGuard,
  invalidateMoldCache,
  listMolds,
  runFimodQuiet,
} from "../../fimod.js";
import { FORMATS } from "../../format.js";
import { PlaygroundWatchRunner } from "../../playgroundWatch.js";
import {
  buildCatalog,
  invalidateRegistryCache,
  listMoldsForSource,
  listSources,
  setPriority,
  showMoldFile,
  showMoldRef,
} from "../../registry.js";
import { isVersionAtLeast, MIN_FIMOD_VERSION, parseFimodVersion } from "../../util.js";

/**
 * The extension parses fimod's JSON output, stderr prefixes and watch status
 * lines. The fake CLI used by the other suites only mirrors what we believe the
 * CLI prints; this suite checks those beliefs against a real binary.
 *
 * Runs only through `npm run test:contract`, which sets FIMOD_CONTRACT_BINARY.
 */
const THRESHOLD_MOLD = `"""Keep rows whose score reaches a threshold."""
# fimod: arg=threshold:int "Minimum score"
# fimod: arg=label:str?=none "Free text"
def transform(data, args, **_):
    return [row for row in data if row["score"] >= args["threshold"]]
`;

/** Data each output format can serialize: CSV needs rows, TOML needs a table. */
const OUTPUT_DATA: Record<string, string> = { csv: '[{"a": 1}]' };

/** A valid sample for each input format, to check the names the extension sends. */
const INPUT_SAMPLES: Record<string, string> = {
  json: '{"a": 1}',
  "json-compact": '{"a": 1}',
  ndjson: '{"a": 1}\n{"a": 2}\n',
  yaml: "a: 1\n",
  toml: "a = 1\n",
  csv: "a\n1\n",
  txt: "hello\n",
  lines: "a\nb\n",
};

suite("fimod CLI contract", function () {
  const binary = process.env.FIMOD_CONTRACT_BINARY;
  let root = "";
  let moldsDir = "";
  let moldPath = "";
  const savedEnv = { HOME: process.env.HOME, FIMOD_CACHE_DIR: process.env.FIMOD_CACHE_DIR };
  let savedBinaryPath: string | undefined;

  suiteSetup(async function () {
    if (!binary) {
      this.skip();
      return;
    }
    await vscode.extensions.getExtension("pytgaen.fimod-vscode")!.activate();

    root = await mkdtemp(path.join(os.tmpdir(), "fimod-contract-"));
    moldsDir = path.join(root, "molds");
    moldPath = path.join(moldsDir, "threshold", "threshold.py");
    await mkdir(path.dirname(moldPath), { recursive: true });
    await writeFile(moldPath, THRESHOLD_MOLD);
    await writeFile(path.join(moldsDir, "threshold", "README.md"), "# Threshold\n");

    // Isolate fimod's configuration and caches from the user's.
    process.env.HOME = path.join(root, "home");
    process.env.FIMOD_CACHE_DIR = path.join(root, "cache");
    const config = vscode.workspace.getConfiguration("fimod");
    savedBinaryPath = config.inspect<string>("binaryPath")?.workspaceValue;
    await config.update("binaryPath", binary, vscode.ConfigurationTarget.Workspace);
    invalidateFimodVersionGuard();
    invalidateRegistryCache();
    invalidateMoldCache();

    const added = await runFimodQuiet(["registry", "add", "contract", moldsDir]);
    assert.strictEqual(added.exitCode, 0, added.stderr);
  });

  suiteTeardown(async () => {
    if (!binary) return;
    process.env.HOME = savedEnv.HOME;
    if (savedEnv.FIMOD_CACHE_DIR === undefined) delete process.env.FIMOD_CACHE_DIR;
    else process.env.FIMOD_CACHE_DIR = savedEnv.FIMOD_CACHE_DIR;
    await vscode.workspace
      .getConfiguration("fimod")
      .update("binaryPath", savedBinaryPath, vscode.ConfigurationTarget.Workspace);
    invalidateFimodVersionGuard();
    invalidateRegistryCache();
    invalidateMoldCache();
    await rm(root, { recursive: true, force: true });
  });

  test("--version is readable and meets the minimum version", async () => {
    const raw = await getVersion();
    assert.ok(raw, "fimod --version failed");
    const version = parseFimodVersion(raw);
    assert.ok(version, `Unreadable version line: ${raw}`);
    assert.ok(isVersionAtLeast(version, MIN_FIMOD_VERSION), `fimod ${version} < ${MIN_FIMOD_VERSION}`);
  });

  test("registry list reports name, kind, location and an optional numeric priority", async () => {
    invalidateRegistryCache();
    const [source] = await listSources();
    assert.deepStrictEqual(
      { name: source.name, kind: source.kind, location: source.location },
      { name: "contract", kind: "local", location: moldsDir },
    );
    assert.ok(source.priority === undefined || typeof source.priority === "number", JSON.stringify(source));

    assert.ok(await setPriority("contract", 5));
    invalidateRegistryCache();
    assert.strictEqual((await listSources())[0].priority, 5);
  });

  test("mold list reports each mold's registry and description", async () => {
    invalidateMoldCache();
    invalidateRegistryCache();
    const expected = { name: "threshold", registry: "contract" };
    const all = await listMolds();
    assert.deepStrictEqual(
      all.map((mold) => ({ name: mold.name, registry: mold.registry })),
      [expected],
    );
    assert.match(all[0].description ?? "", /^Keep rows whose score reaches a threshold/);
    const bySource = await listMoldsForSource("contract");
    assert.deepStrictEqual(
      bySource.map((mold) => ({ name: mold.name, registry: mold.registry })),
      [expected],
    );
  });

  test("mold show reports typed arguments and file locations, by reference and by path", async () => {
    const expectedArgs = [
      { name: "threshold", description: "Minimum score", type: "int", optional: false },
      { name: "label", description: "Free text", type: "str", optional: true, default: "none" },
    ];
    for (const detail of [await showMoldRef("@contract/threshold"), await showMoldFile(moldPath)]) {
      assert.ok(detail, "mold show failed");
      assert.strictEqual(detail.name, "threshold");
      assert.deepStrictEqual(detail.args, expectedArgs);
      assert.strictEqual(detail.sourcePath, moldPath);
      assert.strictEqual(detail.readmePath, path.join(moldsDir, "threshold", "README.md"));
    }
  });

  test("stderr uses the message prefixes and error chain the extension parses", async () => {
    const gate = await runFimodQuiet(
      ["shape", "--input-format", "json", "-e", 'msg_info("loading") or gk_fail("input has no id column")'],
      "{}",
    );
    assert.notStrictEqual(gate.exitCode, 0);
    assert.deepStrictEqual(
      gate.messages.filter((message) => message.level !== "print"),
      [
        { level: "info", text: "loading" },
        { level: "error", text: "input has no id column" },
      ],
    );
    assert.strictEqual(extractErrorSummary(gate), "input has no id column");

    const keyError = await runFimodQuiet(["shape", "--input-format", "json", "-e", 'data["nmae"]'], '{"name": "a"}');
    assert.strictEqual(extractErrorSummary(keyError), "KeyError: nmae");

    const missingArg = await runFimodQuiet(["shape", "--input-format", "json", "-m", moldPath], "[]");
    assert.strictEqual(extractErrorSummary(missingArg), "arg error: threshold is required (expected int)");
  });

  test("watch mode reports each run's messages before its status line", async () => {
    const runner = new PlaygroundWatchRunner();
    const results: { output: string; messages: string[] }[] = [];
    const errors: string[] = [];
    try {
      await runner.startOrUpdate(
        { inputFormat: "json", outputFormat: "json", expression: "data" },
        {
          input: '{"a": 1}',
          inlineScript: { content: 'def transform(data, **_):\n    msg_info("hello")\n    return data' },
        },
        {
          onRunning: () => {},
          onResult: (output, _elapsed, messages) => {
            results.push({ output, messages: messages ?? [] });
          },
          onError: (message) => {
            errors.push(message);
          },
        },
      );
      const deadline = Date.now() + 10_000;
      while (results.length === 0 && errors.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.deepStrictEqual(errors, []);
      assert.ok(results.length > 0, "No watch result");
      assert.deepStrictEqual(JSON.parse(results[0].output), { a: 1 });
      assert.deepStrictEqual(results[0].messages, ["[INFO] hello"]);
    } finally {
      await runner.stop();
    }
  });

  test("every format the extension offers is accepted for input and output", async () => {
    for (const format of FORMATS) {
      const output = await runFimodQuiet(
        ["shape", "--input-format", "json", "--output-format", format, "-e", "data"],
        OUTPUT_DATA[format] ?? '{"a": 1}',
      );
      assert.strictEqual(output.exitCode, 0, `--output-format ${format}: ${extractErrorSummary(output)}`);

      const sample = INPUT_SAMPLES[format];
      assert.ok(sample !== undefined, `No input sample for ${format}`);
      const input = await runFimodQuiet(["shape", "--input-format", format, "-e", "data"], sample);
      assert.strictEqual(input.exitCode, 0, `--input-format ${format}: ${extractErrorSummary(input)}`);
    }
  });
  test("build-catalog takes a registry name or a folder, and refuses remote registries", async () => {
    assert.ok(await buildCatalog({ registry: "contract" }), "build-catalog --registry failed");
    await access(path.join(moldsDir, "catalog.toml"));
    assert.ok(await buildCatalog({ folder: moldsDir }), "build-catalog <folder> failed");

    // Adding a GitHub source needs no network; the extension relies on its kind to hide Build Catalog.
    const added = await runFimodQuiet(["registry", "add", "remote", "https://github.com/pytgaen/fimod-molds"]);
    assert.strictEqual(added.exitCode, 0, added.stderr);
    try {
      invalidateRegistryCache();
      const remote = (await listSources()).find((source) => source.name === "remote");
      assert.ok(remote && remote.kind !== "local", JSON.stringify(remote));
      const refused = await runFimodQuiet(["registry", "build-catalog", "--registry", "remote"]);
      assert.notStrictEqual(refused.exitCode, 0);
    } finally {
      await runFimodQuiet(["registry", "remove", "remote"]);
      invalidateRegistryCache();
    }
  });

  test("with -o, the data goes to the file and print() stays on stdout", async () => {
    const printing = path.join(root, "printing.py");
    await writeFile(printing, 'def transform(data, **_):\n    print("hello")\n    return data\n');
    const outputPath = path.join(root, "printed-output");
    const result = await runFimodQuiet(
      ["shape", "--input-format", "json", "--output-format", "json", "-m", printing, "-o", outputPath],
      '{"a": 1}',
    );
    assert.strictEqual(result.exitCode, 0, extractErrorSummary(result));
    assert.strictEqual(result.stdout.trim(), "hello");
    assert.deepStrictEqual(JSON.parse(await readFile(outputPath, "utf8")), { a: 1 });
  });
});
