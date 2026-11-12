import * as assert from "assert";
import * as vscode from "vscode";
import { getVersion } from "../../fimod.js";
import { disposeStatusBar, initStatusBar, isStatusBarInitializedForTesting } from "../../statusBar.js";

async function waitFor(check: () => boolean, message: string, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(message);
}

suite("getVersion", () => {
  suiteSetup(async () => {
    const ext = vscode.extensions.getExtension("pytgaen.fimod-vscode");
    assert.ok(ext, "Extension not found");
    await ext.activate();
  });

  test("returns fake binary version string", async () => {
    const version = await getVersion();
    assert.ok(version, "getVersion() should return a non-null string");
    assert.ok(version.startsWith("fimod "), `Unexpected format: ${version}`);
    assert.ok(version.includes("1.2.3"), `Expected 1.2.3, got: ${version}`);
  });

  test("returns null when binary is missing", async () => {
    const cfg = vscode.workspace.getConfiguration("fimod");
    const original = cfg.get<string>("binaryPath");
    await cfg.update("binaryPath", "/nonexistent/fimod", vscode.ConfigurationTarget.Workspace);
    try {
      const version = await getVersion();
      assert.strictEqual(version, null);
    } finally {
      await cfg.update("binaryPath", original, vscode.ConfigurationTarget.Workspace);
    }
  });

  test("a pending version refresh cannot revive a disposed status bar", async () => {
    const subscriptions: vscode.Disposable[] = [];
    process.env.FAKE_FIMOD_VERSION_DELAY_MS = "150";
    try {
      const pending = initStatusBar({ subscriptions } as vscode.ExtensionContext);
      await waitFor(isStatusBarInitializedForTesting, "Status bar was not initialized before its pending refresh");
      disposeStatusBar();
      await pending;
      assert.strictEqual(isStatusBarInitializedForTesting(), false);
    } finally {
      delete process.env.FAKE_FIMOD_VERSION_DELAY_MS;
      subscriptions.forEach((disposable) => disposable.dispose());
    }
  });
});
