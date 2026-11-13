import * as assert from "node:assert";
import type * as vscode from "vscode";
import { describeArg, promptMoldArgs, type ArgQuestion } from "../../moldArgsPrompt.js";
import type { MoldArg } from "../../registry.js";

function memoryMemento(): vscode.Memento {
  const values = new Map<string, unknown>();
  return {
    keys: () => [...values.keys()],
    get: <T>(key: string, defaultValue?: T) => (values.has(key) ? (values.get(key) as T) : defaultValue),
    update: async (key: string, value: unknown) => {
      values.set(key, value);
    },
  } as vscode.Memento;
}

const ARGS: MoldArg[] = [
  { name: "threshold", description: "Minimum score", type: "int", optional: false },
  { name: "dry_run", description: "Skip filtering", type: "bool", optional: true, default: "false" },
  { name: "label", description: "Free text" },
];

const choice = { type: "localMold" as const, name: "threshold.py", path: "/molds/threshold.py" };

suite("mold argument prompts", () => {
  test("describes the type and requirement of each argument", () => {
    assert.deepStrictEqual(ARGS.map(describeArg), ["int, required", "bool, optional, default false", "optional"]);
  });

  test("returns name=value pairs and skips empty answers", async () => {
    const answers = ["5", "", "nightly run"];
    const pairs = await promptMoldArgs(choice, {
      loadArgs: async () => ARGS,
      ask: async ({ index }) => answers[index],
      memento: memoryMemento(),
    });
    assert.deepStrictEqual(pairs, ["threshold=5", "label=nightly run"]);
  });

  test("prefills the values entered for the same mold last time", async () => {
    const memento = memoryMemento();
    await promptMoldArgs(choice, {
      loadArgs: async () => ARGS,
      ask: async ({ index }) => ["7", "true", ""][index],
      memento,
    });

    const seen: ArgQuestion[] = [];
    await promptMoldArgs(choice, {
      loadArgs: async () => ARGS,
      ask: async (question) => {
        seen.push(question);
        return question.remembered ?? "";
      },
      memento,
    });
    assert.deepStrictEqual(
      seen.map((question) => question.remembered),
      ["7", "true", undefined],
    );
  });

  test("cancelling one argument cancels the run", async () => {
    const pairs = await promptMoldArgs(choice, {
      loadArgs: async () => ARGS,
      ask: async ({ index }) => (index === 0 ? "5" : undefined),
      memento: memoryMemento(),
    });
    assert.strictEqual(pairs, undefined);
  });

  test("asks nothing for expressions or molds without declared arguments", async () => {
    let asked = false;
    const ask = async () => {
      asked = true;
      return "x";
    };
    assert.deepStrictEqual(await promptMoldArgs({ type: "expression", expr: "data" }, { ask }), []);
    assert.deepStrictEqual(await promptMoldArgs(choice, { loadArgs: async () => [], ask }), []);
    assert.strictEqual(asked, false);
  });
});
