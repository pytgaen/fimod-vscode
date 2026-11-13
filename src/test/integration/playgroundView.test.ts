import * as assert from "node:assert";
import * as vscode from "vscode";

import type { FimodExtensionApi } from "../../extension.js";

async function waitFor(check: () => boolean, message: string, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(message);
}

suite("Playground output view", () => {
  let testing: NonNullable<FimodExtensionApi["testing"]>;

  suiteSetup(async () => {
    const api = await vscode.extensions.getExtension<FimodExtensionApi>("pytgaen.fimod-vscode")!.activate();
    assert.ok(api.testing, "Testing API not available");
    testing = api.testing;
  });

  teardown(() => testing.playground.dispose());

  async function runNonLive(input: string): Promise<void> {
    await testing.playground.open({
      moldRef: { kind: "expression", cliArg: "data", displayName: "Inline expression" },
      preserveFocus: false,
    });
    await testing.playground.setLive(false);
    await testing.playground.setInput(input);
    await testing.playground.run();
  }

  test("a large output is shown as plain text with a notice instead of freezing the panel", async () => {
    const rows = Array.from({ length: 15000 }, (_, id) => ({ id, name: `user-${id}`, team: `team-${id % 16}` }));
    await runNonLive(JSON.stringify(rows));
    await waitFor(
      () => (testing.playground.getRendered()?.output.length ?? 0) > 256 * 1024,
      "The large output was not rendered",
    );
    const rendered = testing.playground.getRendered()!;
    assert.strictEqual(rendered.highlighted, false);
    assert.match(rendered.notice, /^Large output \([\d.]+ (KB|MB)\): syntax highlighting off\.$/);
  });

  test("a small output stays highlighted without a notice", async () => {
    await runNonLive('{"value": 1}');
    await waitFor(() => testing.playground.getRendered()?.output.includes('"value"') ?? false, "No output");
    const rendered = testing.playground.getRendered()!;
    assert.strictEqual(rendered.highlighted, true);
    assert.strictEqual(rendered.notice, "");
  });

  test("typed input is not posted back to the webview it came from", async () => {
    await testing.playground.open({
      moldRef: { kind: "expression", cliArg: "data", displayName: "Inline expression" },
      preserveFocus: false,
    });
    await testing.playground.setLive(false);
    await testing.playground.setInput('{"value": 1}');
    const typed = testing.playground.getSnapshot().lastStateFields ?? [];
    assert.ok(!typed.includes("inputText"), `inputText was echoed: ${typed.join(", ")}`);
    assert.ok(typed.includes("inputEmpty"));

    // A change made by the extension still sends the text.
    await testing.playground.setLive(true);
    assert.ok(testing.playground.getSnapshot().lastStateFields?.includes("inputText"));

    // Nor does the end of the run that follows an edit (it only clears the "changed" flag).
    await testing.playground.setLive(false);
    await testing.playground.setInput('{"value": 2}');
    await testing.playground.run();
    await waitFor(
      () => testing.playground.getSnapshot().lastOutput?.text.includes('"value": 2') ?? false,
      "The run did not finish",
    );
    await waitFor(() => testing.playground.getSnapshot().pendingChange === undefined, "The change stayed pending");
    const afterRun = testing.playground.getSnapshot().lastStateFields ?? [];
    assert.ok(!afterRun.includes("inputText"), `inputText was sent after the run: ${afterRun.join(", ")}`);
  });

  test("Open in Editor shows the output in an editor with the matching language", async () => {
    await runNonLive('{"value": 1}');
    await waitFor(() => testing.playground.getSnapshot().lastOutput !== undefined, "No output");
    const output = testing.playground.getSnapshot().lastOutput!.text;

    await testing.playground.openOutputInEditor();
    const editor = vscode.window.activeTextEditor;
    try {
      assert.ok(editor, "An editor should be active");
      assert.strictEqual(editor.document.isUntitled, true);
      assert.strictEqual(editor.document.getText(), output);
      assert.strictEqual(editor.document.languageId, "json");
    } finally {
      await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
    }
  });

  async function pressAndWait(press: Parameters<typeof testing.playground.pressKey>[0]) {
    await testing.playground.pressKey(press);
    await waitFor(() => testing.playground.getRendered()?.field !== undefined, "The key press was not reported");
    return testing.playground.getRendered()!.field!;
  }

  test("Tab indents in the input and Escape then Tab leaves the field alone", async () => {
    await runNonLive('{"value": 1}');
    const indented = await pressAndWait({
      target: "input",
      key: "Tab",
      value: "ab",
      selectionStart: 1,
      selectionEnd: 1,
    });
    assert.deepStrictEqual(indented, { value: "a    b", selectionStart: 5, selectionEnd: 5 });

    await pressAndWait({ target: "input", key: "Escape", value: "x", selectionStart: 1, selectionEnd: 1 });
    const untouched = await pressAndWait({ target: "input", key: "Tab" });
    assert.strictEqual(untouched.value, "x");
  });

  test("Ctrl+Enter sends the pending edit and runs", async () => {
    await runNonLive('{"value": 1}');
    await waitFor(() => testing.playground.getSnapshot().lastOutput?.text.includes('"value": 1') ?? false, "No output");
    await testing.playground.pressKey({
      target: "input",
      key: "Enter",
      ctrlKey: true,
      value: '{"value": 2}',
      selectionStart: 0,
      selectionEnd: 0,
    });
    await waitFor(
      () => testing.playground.getSnapshot().lastOutput?.text.includes('"value": 2') ?? false,
      "Ctrl+Enter did not run the edited input",
      3_000,
    );
  });

  test("messages from a successful run are listed under the output", async () => {
    process.env.FAKE_FIMOD_STDERR = "[INFO] loading 3 rows\n[WARN] 1 row skipped";
    try {
      await runNonLive('{"value": 1}');
      await waitFor(() => (testing.playground.getRendered()?.messages.length ?? 0) > 0, "No messages rendered");
      assert.deepStrictEqual(testing.playground.getRendered()!.messages, [
        "[INFO] loading 3 rows",
        "[WARN] 1 row skipped",
      ]);
    } finally {
      delete process.env.FAKE_FIMOD_STDERR;
    }

    await testing.playground.setInput('{"value": 2}');
    await testing.playground.run();
    await waitFor(() => testing.playground.getRendered()?.output.includes('"value": 2') ?? false, "No second output");
    assert.deepStrictEqual(testing.playground.getRendered()!.messages, [], "A run without messages hides the list");
  });

  test("the output is still shown after switching to another tab and back", async () => {
    await runNonLive('{"value": 1}');
    await waitFor(() => testing.playground.getRendered()?.output.includes('"value": 1') ?? false, "No output");

    // Hide the panel behind another tab, then come back by closing that tab, as a user would.
    // In non-live mode nothing reruns, so the panel must restore what it showed.
    const doc = await vscode.workspace.openTextDocument({ content: "other tab", language: "plaintext" });
    await vscode.window.showTextDocument(doc, { viewColumn: testing.playground.viewColumn(), preview: false });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
    await waitFor(() => testing.playground.getSnapshot().active, "The Playground did not come back");

    // A webview hidden behind another tab is reloaded when shown again: ask until it answers.
    const deadline = Date.now() + 5_000;
    while (testing.playground.getRendered() === undefined && Date.now() < deadline) {
      await testing.playground.requestRendered();
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.ok(testing.playground.getRendered(), "The panel did not answer");
    await waitFor(
      () => testing.playground.getRendered()?.output.includes('"value": 1') ?? false,
      `The output was lost: ${JSON.stringify(testing.playground.getRendered()?.output)}`,
      2_000,
    );
  });
});
