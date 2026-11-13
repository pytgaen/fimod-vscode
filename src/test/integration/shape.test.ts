import * as assert from "node:assert";
import * as vscode from "vscode";
import * as os from "node:os";
import * as path from "node:path";
import { mkdtemp, access, readFile, rm, writeFile } from "node:fs/promises";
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
      await shape(undefined, { choice: { type: "expression", expr: "data" }, preview: false });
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

suite("Shape mold arguments", () => {
  suiteSetup(async () => {
    await vscode.extensions.getExtension("pytgaen.fimod-vscode")!.activate();
    await vscode.workspace
      .getConfiguration("fimod.shape")
      .update("preview", false, vscode.ConfigurationTarget.Workspace);
  });

  suiteTeardown(async () => {
    delete process.env.FAKE_FIMOD_ECHO_ARGS;
    await vscode.workspace
      .getConfiguration("fimod.shape")
      .update("preview", undefined, vscode.ConfigurationTarget.Workspace);
  });

  async function withMold(
    directives: string,
    run: (moldPath: string, doc: vscode.TextDocument) => Promise<void>,
  ): Promise<void> {
    const dir = await mkdtemp(path.join(os.tmpdir(), "fimod-shape-args-"));
    const moldPath = path.join(dir, "threshold.py");
    await writeFile(moldPath, `${directives}def transform(data, args, **_):\n    return data\n`);
    process.env.FAKE_FIMOD_ECHO_ARGS = "1";
    const doc = await vscode.workspace.openTextDocument({ content: '{"value":1}', language: "json" });
    await vscode.window.showTextDocument(doc);
    try {
      await run(moldPath, doc);
    } finally {
      delete process.env.FAKE_FIMOD_ECHO_ARGS;
      await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
      await rm(dir, { recursive: true, force: true });
    }
  }

  const argValues = (doc: vscode.TextDocument): string[] => {
    const args = (JSON.parse(doc.getText()) as { args: string[] }).args;
    return args.filter((_, index) => args[index - 1] === "--arg");
  };

  test("passes explicit arguments to fimod as --arg", async () => {
    await withMold('# fimod: arg=threshold:int "Minimum score"\n', async (moldPath, doc) => {
      await shape(undefined, {
        choice: { type: "localMold", name: "threshold.py", path: moldPath },
        preview: false,
        moldArgs: ["threshold=5"],
      });
      assert.deepStrictEqual(argValues(doc), ["threshold=5"]);
    });
  });

  test("prompts for each declared argument and skips the ones left empty", async () => {
    const directives = '# fimod: arg=label:str? "Free text"\n# fimod: arg=note "Untyped"\n';
    await withMold(directives, async (moldPath, doc) => {
      const pending = shape(undefined, {
        choice: { type: "localMold", name: "threshold.py", path: moldPath },
        preview: false,
      });
      let done = false;
      void pending.finally(() => (done = true));
      let accepts = 0;
      while (!done && accepts < 20) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        if (!done) {
          await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
          accepts++;
        }
      }
      await pending;
      assert.ok(accepts >= 2, `Expected two argument prompts, Shape finished after ${accepts} accept(s)`);
      assert.deepStrictEqual(argValues(doc), []);
    });
  });
});

suite("Shape preview decision", () => {
  suiteSetup(async () => {
    await vscode.extensions.getExtension("pytgaen.fimod-vscode")!.activate();
  });

  function previewTab(): vscode.Tab | undefined {
    return vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .find((tab) => tab.input instanceof vscode.TabInputTextDiff && tab.input.modified.scheme === "fimod-preview");
  }

  async function runWithDecision(
    decide: (tab: vscode.Tab) => Thenable<unknown>,
    options: { outputFormat?: string } = {},
  ): Promise<vscode.TextDocument> {
    const doc = await vscode.workspace.openTextDocument({ content: '{"value":1}', language: "json" });
    await vscode.window.showTextDocument(doc);
    // Through the command, so ✓ and ✗ resolve the extension's own preview.
    const pending = vscode.commands.executeCommand("fimod.shape", undefined, {
      choice: { type: "expression", expr: "data" },
      preview: true,
      ...options,
    });
    const deadline = Date.now() + 5000;
    let tab = previewTab();
    while (!tab) {
      assert.ok(Date.now() < deadline, "The preview diff did not open");
      await new Promise((resolve) => setTimeout(resolve, 25));
      tab = previewTab();
    }
    await decide(tab);
    await pending;
    assert.strictEqual(previewTab(), undefined, "The preview diff should be closed after the decision");
    return doc;
  }

  async function closeDoc(doc: vscode.TextDocument): Promise<void> {
    await vscode.window.showTextDocument(doc);
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
  }

  test("✓ Apply replaces the document with the previewed result", async () => {
    const doc = await runWithDecision(() => vscode.commands.executeCommand("fimod.shapeApply"));
    try {
      assert.strictEqual(doc.getText(), '{\n  "value": 1\n}');
    } finally {
      await closeDoc(doc);
    }
  });

  test("✗ Discard leaves the document unchanged", async () => {
    const doc = await runWithDecision(() => vscode.commands.executeCommand("fimod.shapeDiscard"));
    try {
      assert.strictEqual(doc.getText(), '{"value":1}');
    } finally {
      await closeDoc(doc);
    }
  });

  test("closing the preview without choosing discards", async () => {
    const doc = await runWithDecision((tab) => vscode.window.tabGroups.close(tab));
    try {
      assert.strictEqual(doc.getText(), '{"value":1}');
    } finally {
      await closeDoc(doc);
    }
  });

  test("⊕ Save to New File writes a converted result to a new file and leaves the document unchanged", async () => {
    const api = await vscode.extensions.getExtension<FimodExtensionApi>("pytgaen.fimod-vscode")!.activate();
    const dir = await mkdtemp(path.join(os.tmpdir(), "fimod-shape-newfile-"));
    const target = vscode.Uri.file(path.join(dir, "converted.yaml"));
    api.testing!.shape.setSaveDialog(async () => target);
    try {
      const doc = await runWithDecision(() => vscode.commands.executeCommand("fimod.shapeSaveToNewFile"), {
        outputFormat: "yaml",
      });
      try {
        assert.strictEqual(doc.getText(), '{"value":1}');
        // The fake CLI echoes its input as JSON, whatever the output format.
        assert.strictEqual(
          Buffer.from(await vscode.workspace.fs.readFile(target)).toString("utf-8"),
          '{\n  "value": 1\n}\n',
        );
        assert.strictEqual(vscode.window.activeTextEditor?.document.uri.fsPath, target.fsPath);
        await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
      } finally {
        await closeDoc(doc);
      }
    } finally {
      api.testing!.shape.setSaveDialog(undefined);
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("Save to New File is ignored when the format does not change", async () => {
    const doc = await runWithDecision(async () => {
      await vscode.commands.executeCommand("fimod.shapeSaveToNewFile");
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.ok(previewTab(), "The preview should still be open");
      await vscode.commands.executeCommand("fimod.shapeDiscard");
    });
    try {
      assert.strictEqual(doc.getText(), '{"value":1}');
    } finally {
      await closeDoc(doc);
    }
  });
});

suite("Shape selection indentation", () => {
  suiteSetup(async () => {
    await vscode.extensions.getExtension("pytgaen.fimod-vscode")!.activate();
  });

  for (const [label, startCharacter] of [
    ["whole lines", 0],
    ["from inside the indentation", 2],
  ] as const) {
    test(`keeps the indentation of a selected block (${label})`, async () => {
      const content = '[\n  {\n    "a": 1\n  }\n]';
      const doc = await vscode.workspace.openTextDocument({ content, language: "json" });
      const editor = await vscode.window.showTextDocument(doc);
      editor.selection = new vscode.Selection(1, startCharacter, 3, 3);
      try {
        // The fake CLI re-serializes the JSON block from column 0, as fimod does.
        await shape(undefined, { choice: { type: "expression", expr: "data" }, preview: false });
        assert.strictEqual(doc.getText(), content);
      } finally {
        await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
      }
    });
  }
});

suite("Shape output size", () => {
  suiteSetup(async () => {
    await vscode.extensions.getExtension("pytgaen.fimod-vscode")!.activate();
  });

  teardown(() => {
    delete process.env.FAKE_FIMOD_OUTPUT_BYTES;
    delete process.env.FAKE_FIMOD_CALL_LOG;
  });

  test("an output larger than the stdout buffer still reaches the document", async () => {
    const size = 25 * 1024 * 1024;
    process.env.FAKE_FIMOD_OUTPUT_BYTES = String(size);
    const doc = await vscode.workspace.openTextDocument({ content: '{"value":1}', language: "json" });
    await vscode.window.showTextDocument(doc);
    try {
      await shape(undefined, { choice: { type: "expression", expr: "data" }, preview: false, moldArgs: [] });
      assert.strictEqual(doc.getText().length, size);
    } finally {
      await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
    }
  });

  test("the temporary output file is removed", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "fimod-shape-log-"));
    const log = path.join(dir, "calls.log");
    process.env.FAKE_FIMOD_CALL_LOG = log;
    const doc = await vscode.workspace.openTextDocument({ content: '{"value":1}', language: "json" });
    await vscode.window.showTextDocument(doc);
    try {
      await shape(undefined, { choice: { type: "expression", expr: "data" }, preview: false, moldArgs: [] });
      const calls = (await readFile(log, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[]);
      const shapeCall = calls.find((args) => args.includes("shape"))!;
      const outputPath = shapeCall[shapeCall.indexOf("-o") + 1];
      assert.ok(outputPath, `No -o in ${JSON.stringify(shapeCall)}`);
      await assert.rejects(access(path.dirname(outputPath)), "The temporary directory should be removed");
    } finally {
      await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
      await rm(dir, { recursive: true, force: true });
    }
  });
});
