import * as assert from "assert";
import {
  buildCommandText,
  buildMoldRunPlan,
  ClaymationParseError,
  createLatestRunGate,
  cssGridTemplateAreas,
  initialClayValues,
  interpolate,
  parseClaymation,
  parseLayoutMatrix,
} from "../../claymation.js";

suite("claymation parser", () => {
  test("parses variables, mold and layout", () => {
    const spec = parseClaymation(`
version = "1"

[meta]
name = "json-explorer"

[vars]
file = { type = "filepicker", glob = "*.json", default = "data.json" }
mode = { type = "select", options = ["full", "delta"], default = "delta" }
flag = { type = "toggle", default = true }

[mold]
input = "{file}"
script = "@my-mold"
args = { mode = "{mode}", enabled = "{flag}" }

[layout]
grid = """
vv|oo
vv|oo
"""

[layout.panes]
v = "vars"
o = { source = "mold", title = "Result", scroll = true }
`);

    assert.strictEqual(spec.version, "1");
    assert.strictEqual(spec.meta.name, "json-explorer");
    assert.strictEqual(spec.vars.file.type, "filepicker");
    assert.deepStrictEqual(spec.vars.mode.options, ["full", "delta"]);
    assert.strictEqual(spec.layout.panes.o.title, "Result");

    const values = initialClayValues(spec);
    assert.deepStrictEqual({ ...values }, { file: "data.json", mode: "delta", flag: "true" });

    const plan = buildMoldRunPlan(spec, values);
    assert.deepStrictEqual(plan, {
      debug: undefined,
      inputPath: "data.json",
      inputFormat: undefined,
      outputFormat: undefined,
      moldArgs: ["mode=delta", "enabled=true"],
      mold: "@my-mold",
    });
  });

  test("parses standard multiline arrays and quoted table keys", () => {
    const spec = parseClaymation(`
[vars."display.mode"]
type = "select"
options = [
  "full",
  "delta", # trailing comments are valid in multiline arrays
]
default = "delta"
debounce_ms = 1_000
`);

    assert.deepStrictEqual(spec.vars["display.mode"].options, ["full", "delta"]);
    assert.strictEqual(spec.vars["display.mode"].debounce_ms, 1_000);
    assert.deepStrictEqual({ ...initialClayValues(spec) }, { "display.mode": "delta" });
  });

  test("normalizes TOML dates and lossless 64-bit integers in metadata", () => {
    const spec = parseClaymation(`
[meta]
released = 1979-05-27
build = 9223372036854775807
floor = -9223372036854775808
`);

    assert.strictEqual(spec.meta.released, "1979-05-27");
    assert.strictEqual(spec.meta.build, "9223372036854775807");
    assert.strictEqual(spec.meta.floor, "-9223372036854775808");
  });

  test("rejects TOML integers outside the signed 64-bit range", () => {
    for (const value of ["9223372036854775808", "-9223372036854775809"]) {
      assert.throws(
        () => parseClaymation(`[meta]\nbuild = ${value}\n`),
        (error: unknown) =>
          error instanceof ClaymationParseError && error.message.includes("outside the signed 64-bit range"),
      );
    }
  });

  test("preserves special TOML keys without prototype mutation", () => {
    const spec = parseClaymation(`
[vars.__proto__]
type = "text"
default = "safe"

[layout]
grid = "p"

[layout.panes.__proto__]
source = "{__proto__}"
`);
    const values = initialClayValues(spec);

    assert.strictEqual(Object.getPrototypeOf(spec.vars), null);
    assert.strictEqual(Object.getPrototypeOf(spec.layout.panes), null);
    assert.strictEqual(Object.getPrototypeOf(values), null);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(spec.vars, "__proto__"), true);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(spec.layout.panes, "__proto__"), true);
    assert.strictEqual(interpolate("{__proto__}", values), "safe");
    assert.strictEqual(interpolate("{constructor}", values), "");
  });

  test("rejects variable names that cannot be interpolated", () => {
    for (const name of ["1x", "a b", ""]) {
      assert.throws(
        () => parseClaymation(`[vars.${JSON.stringify(name)}]\ntype = "text"\n`),
        (error: unknown) => error instanceof ClaymationParseError && error.message.includes("Variable name"),
      );
    }
  });

  test("reports TOML parser line and column", () => {
    assert.throws(
      () =>
        parseClaymation(`version = "1"
[vars]
mode = [
`),
      (error: unknown) =>
        error instanceof ClaymationParseError &&
        error.line === 4 &&
        typeof error.column === "number" &&
        error.message.startsWith("Line 4, column"),
    );
  });

  test("parses layout matrix and CSS areas", () => {
    const matrix = parseLayoutMatrix(`
vv|oo
---
vv|pp
`);
    assert.deepStrictEqual(matrix.rows, [
      ["v", "v", "o", "o"],
      ["v", "v", "p", "p"],
    ]);
    assert.strictEqual(cssGridTemplateAreas(matrix), '"v v o o"\n"v v p p"');
  });

  test("interpolates placeholders", () => {
    assert.strictEqual(
      interpolate("docker logs --tail {lines} {container}", { lines: "50", container: "api" }),
      "docker logs --tail 50 api",
    );
  });

  test("builds command text", () => {
    const spec = parseClaymation(`
[vars]
container = { type = "text", default = "api" }

[command]
template = "docker logs {container}"
run = "manual"
`);
    assert.strictEqual(buildCommandText(spec.command, initialClayValues(spec)), "docker logs api");
  });

  test("treats multiline mold script as inline script", () => {
    const spec = parseClaymation(`
[mold]
script = """
def transform(data, args, env, headers, pipeline, **_):
    return data
"""
`);
    const plan = buildMoldRunPlan(spec, {});
    assert.ok(plan?.inlineScript?.includes("def transform"));
  });

  test("prevents a slower older run from publishing after a newer run", async () => {
    const gate = createLatestRunGate();
    const published: string[] = [];
    let finishOldRun: ((value: string) => void) | undefined;

    const publishAfter = async (generation: number, result: Promise<string>) => {
      const value = await result;
      if (gate.isCurrent(generation)) published.push(value);
    };

    const oldGeneration = gate.begin();
    const oldResult = new Promise<string>((resolve) => {
      finishOldRun = resolve;
    });
    const oldRun = publishAfter(oldGeneration, oldResult);

    const newGeneration = gate.begin();
    await publishAfter(newGeneration, Promise.resolve("new"));
    finishOldRun?.("old");
    await oldRun;

    assert.deepStrictEqual(published, ["new"]);
  });

  test("keeps the latest request when dialogs resolve out of order", async () => {
    const gate = createLatestRunGate();
    let selected = "";
    let finishFirstDialog: ((value: string) => void) | undefined;

    const applySelection = async (generation: number, selection: Promise<string>) => {
      const value = await selection;
      if (gate.isCurrent(generation)) selected = value;
    };

    const firstGeneration = gate.begin();
    const firstDialog = new Promise<string>((resolve) => {
      finishFirstDialog = resolve;
    });
    const firstRequest = applySelection(firstGeneration, firstDialog);

    const secondGeneration = gate.begin();
    await applySelection(secondGeneration, Promise.resolve("second"));
    finishFirstDialog?.("first");
    await firstRequest;

    assert.strictEqual(selected, "second");
  });
});
