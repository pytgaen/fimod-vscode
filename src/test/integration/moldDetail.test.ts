import * as assert from "node:assert";
import * as os from "node:os";
import * as path from "node:path";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import * as vscode from "vscode";

import type { FimodExtensionApi } from "../../extension.js";

async function waitFor(check: () => boolean | Promise<boolean>, message: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(message);
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

suite("Mold Detail Playground handoff", () => {
  let testing: NonNullable<FimodExtensionApi["testing"]>;

  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension<FimodExtensionApi>("pytgaen.fimod-vscode");
    assert.ok(extension, "Extension not found");
    const api = await extension.activate();
    assert.ok(api.testing, "Testing API not available");
    testing = api.testing;
  });

  teardown(() => {
    testing.moldDetail.dispose();
    testing.playground.dispose();
  });

  test("the public Mold Detail command opens its mold in the shared Playground", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "fimod-mold-detail-"));
    const moldPath = path.join(tempDir, "upper.py");

    try {
      await writeFile(
        moldPath,
        '"""Uppercase a text value."""\n\ndef transform(data):\n    return str(data).upper()\n',
      );

      await vscode.commands.executeCommand("fimod.moldShowDetail", {
        name: "upper",
        localPath: moldPath,
      });

      const html = testing.moldDetail.getHtml();
      assert.ok(html, "Mold Detail panel should be open");
      assert.ok(html.includes("Open in Playground"), "Mold Detail should expose the Playground action");
      assert.ok(!html.includes("Try it"), "Mold Detail should no longer embed the former Try It surface");
      assert.ok(!html.includes('id="run"'), "Mold Detail should not retain a duplicate Run action");

      await testing.moldDetail.openInPlayground();

      const snapshot = testing.playground.getSnapshot();
      assert.strictEqual(snapshot.hasPanel, true, "Playground panel should be open");
      assert.strictEqual(snapshot.active, true, "Open in Playground should focus the shared Playground");
      assert.strictEqual(snapshot.title, "Playground upper");
      assert.deepStrictEqual(snapshot.mold, {
        kind: "mold",
        cliArg: moldPath,
        displayName: "upper",
        fsPath: moldPath,
      });
    } finally {
      testing.moldDetail.dispose();
      testing.playground.dispose();
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("a registry Mold Detail keeps its selected source in Playground", async () => {
    await vscode.commands.executeCommand("fimod.moldShowDetail", {
      name: "shared",
      registry: "secondary",
    });

    await testing.moldDetail.openInPlayground();

    assert.deepStrictEqual(testing.playground.getSnapshot().mold, {
      kind: "mold",
      cliArg: "@secondary/shared",
      displayName: "shared",
    });
  });

  test("a handoff cancels an obsolete non-live run and publishes the selected mold", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "fimod-mold-handoff-"));
    const moldPath = path.join(tempDir, "selected.py");
    const startedPath = path.join(tempDir, "started");
    const cancelledPath = path.join(tempDir, "cancelled");
    process.env.FAKE_FIMOD_ECHO_TRANSFORM = "1";

    try {
      await writeFile(moldPath, "def transform(data):\n    return data\n");
      await testing.playground.open({
        moldRef: {
          kind: "expression",
          cliArg: "data",
          displayName: "Inline expression",
        },
        preserveFocus: false,
      });
      await testing.playground.setLive(false);
      await testing.playground.setInput(
        JSON.stringify({
          value: "handoff",
          __delay_ms: 700,
          __started_path: startedPath,
          __cancelled_path: cancelledPath,
        }),
      );
      await testing.playground.run();
      await waitFor(() => fileExists(startedPath), "The obsolete run did not start");

      await vscode.commands.executeCommand("fimod.moldShowDetail", {
        name: "selected",
        localPath: moldPath,
      });
      await testing.moldDetail.openInPlayground();

      await waitFor(() => fileExists(cancelledPath), "The obsolete non-live run was not cancelled");
      await waitFor(() => {
        const output = testing.playground.getSnapshot().lastOutput?.text;
        if (!output) return false;
        return (JSON.parse(output) as { __transform?: string }).__transform === moldPath;
      }, "The selected mold did not produce the final Playground output");

      const snapshot = testing.playground.getSnapshot();
      assert.strictEqual(snapshot.inlineMode, false);
      assert.strictEqual(snapshot.mold?.cliArg, moldPath);
    } finally {
      delete process.env.FAKE_FIMOD_ECHO_TRANSFORM;
      testing.moldDetail.dispose();
      testing.playground.dispose();
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("non-live option changes mark stale without auto-running", async () => {
    await testing.playground.open({
      moldRef: {
        kind: "expression",
        cliArg: ".",
        displayName: "Inline expression",
      },
      preserveFocus: false,
    });
    await testing.playground.setLive(false);
    await testing.playground.setInput('{"value":1}');
    await testing.playground.run();

    await waitFor(() => testing.playground.getSnapshot().lastOutput?.format === "json", "Initial run did not finish");
    const previousOutput = testing.playground.getSnapshot().lastOutput;

    await testing.playground.setOutputFormat("yaml");
    await new Promise((resolve) => setTimeout(resolve, 350));

    const snapshot = testing.playground.getSnapshot();
    assert.strictEqual(snapshot.live, false);
    assert.strictEqual(snapshot.pendingChange, "options");
    assert.deepStrictEqual(snapshot.lastOutput, previousOutput, "Non-live option change should not auto-run");
  });

  test("a live edit invalidates the active execution before posting webview state", async () => {
    await testing.playground.open({
      moldRef: {
        kind: "expression",
        cliArg: ".",
        displayName: "Inline expression",
      },
      preserveFocus: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));

    const before = testing.playground.getSnapshot().executionGeneration;
    const pendingChange = testing.playground.setInput('{"value":"latest"}');
    const during = testing.playground.getSnapshot().executionGeneration;

    assert.ok(during > before, "A live edit must invalidate obsolete callbacks before its first await");
    await pendingChange;
  });

  test("an obsolete detail load cannot replace a newer selection or handoff", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "fimod-mold-detail-race-"));
    const oldPath = path.join(tempDir, "old.py");
    const newPath = path.join(tempDir, "new.py");
    const blocker = testing.moldDetail.blockNextLocalLoad(oldPath);

    try {
      await writeFile(oldPath, '"""Old mold."""\ndef transform(data):\n    return data\n');
      await writeFile(newPath, '"""New mold."""\ndef transform(data):\n    return data\n');

      const obsoleteOpen = vscode.commands.executeCommand("fimod.moldShowDetail", {
        name: "old",
        localPath: oldPath,
      });
      await blocker.reached;
      await vscode.commands.executeCommand("fimod.moldShowDetail", {
        name: "new",
        localPath: newPath,
      });
      blocker.release();
      await obsoleteOpen;

      const html = testing.moldDetail.getHtml();
      assert.ok(html?.includes("New mold."), "The newer Mold Detail should remain rendered");
      assert.ok(!html?.includes("Old mold."), "The obsolete load must not overwrite the panel");

      await testing.moldDetail.openInPlayground();
      assert.strictEqual(testing.playground.getSnapshot().mold?.cliArg, newPath);
    } finally {
      blocker.release();
      testing.moldDetail.dispose();
      testing.playground.dispose();
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
