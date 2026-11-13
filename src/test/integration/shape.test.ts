import * as assert from "node:assert";
import * as vscode from "vscode";
import * as os from "node:os";
import * as path from "node:path";
import { mkdtemp, access, rm } from "node:fs/promises";
import { shape } from "../../shape.js";
import type { FimodExtensionApi } from "../../extension.js";

suite("Shape document protection", () => {
  suiteSetup(async () => {
    await vscode.extensions.getExtension("pytgaen.fimod-vscode")!.activate();
  });

  for (const selected of [false, true]) {
    test(`preserves concurrent edits (${selected ? "selection" : "document"})`, async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), "fimod-shape-test-"));
      const started = path.join(dir, "started");
      const input = JSON.stringify({ __delay_ms: 500, __started_path: started });
      const doc = await vscode.workspace.openTextDocument({ content: input, language: "json" });
      const editor = await vscode.window.showTextDocument(doc);
      if (selected) editor.selection = new vscode.Selection(doc.positionAt(0), doc.positionAt(input.length));
      const pending = shape(undefined, {
        choice: { type: "expression", expr: "data" },
        preview: false,
        chooseFormats: false,
      });
      try {
        const deadline = Date.now() + 5000;
        while (
          !(await access(started).then(
            () => true,
            () => false,
          ))
        ) {
          assert.ok(Date.now() < deadline, "CLI did not start");
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        await editor.edit((edit) => edit.insert(doc.positionAt(0), "user edit\n"));
        await pending;
        assert.strictEqual(doc.getText(), "user edit\n" + input);
      } finally {
        await pending;
        await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
        await rm(dir, { recursive: true, force: true });
      }
    });
  }

  test("applies a transform when the document is unchanged", async () => {
    const doc = await vscode.workspace.openTextDocument({ content: '{"value":1}', language: "json" });
    await vscode.window.showTextDocument(doc);
    try {
      await shape(undefined, { choice: { type: "expression", expr: "data" }, preview: false, chooseFormats: false });
      assert.strictEqual(doc.getText(), '{\n  "value": 1\n}');
    } finally {
      await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
    }
  });
});

suite("Shape picker", () => {
  let testing: NonNullable<FimodExtensionApi["testing"]>;
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  suiteSetup(async () => {
    const api = await vscode.extensions.getExtension<FimodExtensionApi>("pytgaen.fimod-vscode")!.activate();
    assert.ok(api.testing, "Testing API not available");
    testing = api.testing;
    await vscode.workspace
      .getConfiguration("fimod.shape")
      .update("preview", false, vscode.ConfigurationTarget.Workspace);
  });

  suiteTeardown(async () => {
    await vscode.workspace
      .getConfiguration("fimod.shape")
      .update("preview", undefined, vscode.ConfigurationTarget.Workspace);
  });

  teardown(() => {
    delete process.env.FAKE_FIMOD_LIST_DELAY_MS;
    delete process.env.FAKE_FIMOD_ECHO_TRANSFORM;
  });

  test("opens before the mold list arrives and puts the last choice first", async () => {
    await vscode.commands.executeCommand("fimod.registryRefresh");
    testing.shape.rememberChoice({ type: "expression", expr: "data['value']" });
    process.env.FAKE_FIMOD_LIST_DELAY_MS = "3000";
    process.env.FAKE_FIMOD_ECHO_TRANSFORM = "1";
    const doc = await vscode.workspace.openTextDocument({ content: '{"value":1}', language: "json" });
    await vscode.window.showTextDocument(doc);
    try {
      const started = Date.now();
      const pending = vscode.commands.executeCommand("fimod.shape");
      await sleep(400);
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      await pending;
      assert.ok(Date.now() - started < 2500, "The picker should not wait for the mold list");
      assert.match(doc.getText(), /"__transform": "expr:data\['value'\]"/);
    } finally {
      await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
    }
  });
});

suite("Shape expression editing", () => {
  suiteSetup(async () => {
    await vscode.extensions.getExtension("pytgaen.fimod-vscode")!.activate();
    await vscode.workspace
      .getConfiguration("fimod.shape")
      .update("preview", false, vscode.ConfigurationTarget.Workspace);
  });

  suiteTeardown(async () => {
    delete process.env.FAKE_FIMOD_ECHO_TRANSFORM;
    await vscode.workspace
      .getConfiguration("fimod.shape")
      .update("preview", undefined, vscode.ConfigurationTarget.Workspace);
  });

  test("reopening Shape with an expression prefills the picker so it can be fixed", async () => {
    process.env.FAKE_FIMOD_ECHO_TRANSFORM = "1";
    const doc = await vscode.workspace.openTextDocument({ content: '{"value":1}', language: "json" });
    await vscode.window.showTextDocument(doc);
    try {
      const pending = vscode.commands.executeCommand("fimod.shape", undefined, { initialValue: "data['vlaue']" });
      await new Promise((resolve) => setTimeout(resolve, 400));
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      await pending;
      assert.match(doc.getText(), /"__transform": "expr:data\['vlaue'\]"/);
    } finally {
      await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
    }
  });
});
