import * as assert from "assert";
import * as vscode from "vscode";
import { inlineScriptItems } from "../../moldPicker.js";

suite("inline script picker items", () => {
  test("adds an executable inline script choice when enabled", () => {
    const items = inlineScriptItems({ includeInlineScript: true, inlineScriptActive: true });

    assert.strictEqual(items[0].label, "Transform Source");
    assert.strictEqual(items[0].kind, vscode.QuickPickItemKind.Separator);
    assert.strictEqual(items[1].label, "$(code) Inline script");
    assert.strictEqual(items[1].description, "current");
    assert.deepStrictEqual((items[1] as any).choice, { type: "inlineScript" });
  });

  test("does not add inline script choices outside Playground", () => {
    assert.deepStrictEqual(inlineScriptItems({ includeInlineScript: false }), []);
  });
});
