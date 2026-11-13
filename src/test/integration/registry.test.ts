import * as assert from "node:assert";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import type { FimodExtensionApi } from "../../extension.js";
import { defaultSourceName, validatePriority, validateSourceName } from "../../registryForms.js";
import type { RegistrySource } from "../../registry.js";
import { RegistryTreeProvider } from "../../registryTree.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Accept whatever quick input is open until the command finishes. Accepting with
 * nothing open does nothing, so the fimod call after the last prompt is harmless.
 */
async function acceptUntilDone(pending: Thenable<unknown>): Promise<void> {
  let done = false;
  void Promise.resolve(pending).finally(() => {
    done = true;
  });
  for (let attempt = 0; attempt < 40 && !done; attempt++) {
    await sleep(250);
    if (!done) await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
  }
  await pending;
}

suite("registry source names", () => {
  test("suggests the folder name or the repository name", () => {
    assert.strictEqual(defaultSourceName("/home/me/team-molds/"), "team-molds");
    assert.strictEqual(defaultSourceName("https://github.com/pytgaen/fimod-molds"), "fimod-molds");
    assert.strictEqual(defaultSourceName("github.com/pytgaen/fimod-molds/tree/main/molds"), "fimod-molds");
    assert.strictEqual(defaultSourceName("https://gitlab.com/group/shared.git"), "shared");
    assert.strictEqual(defaultSourceName("https://example.com/catalogs/My Molds"), "My-Molds");
  });

  test("rejects names that would break @source/mold references", () => {
    assert.strictEqual(validateSourceName("team", []), undefined);
    assert.match(validateSourceName("", []) ?? "", /Enter a name/);
    assert.match(validateSourceName("my molds", []) ?? "", /without spaces/);
    assert.match(validateSourceName("a/b", []) ?? "", /without spaces/);
    assert.match(validateSourceName("team", ["team"]) ?? "", /already exists/);
  });

  test("accepts whole-number priorities only", () => {
    assert.strictEqual(validatePriority("0"), undefined);
    assert.strictEqual(validatePriority(" 12 "), undefined);
    assert.ok(validatePriority("-1"));
    assert.ok(validatePriority("high"));
  });
});

suite("Registry commands", () => {
  let testing: NonNullable<FimodExtensionApi["testing"]>;
  let dir = "";
  let stateFile = "";
  let callLog = "";

  const local: RegistrySource = { name: "team", kind: "local", location: "/molds/team", priority: 7 };
  const remote: RegistrySource = { name: "community", kind: "github", location: "https://github.com/o/r" };

  suiteSetup(async () => {
    const api = (await vscode.extensions.getExtension("pytgaen.fimod-vscode")!.activate()) as FimodExtensionApi;
    assert.ok(api.testing, "Testing API not available");
    testing = api.testing;
  });

  setup(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "fimod-registry-"));
    stateFile = path.join(dir, "sources.json");
    callLog = path.join(dir, "calls.log");
    await writeFile(stateFile, JSON.stringify([local, remote]));
    process.env.FAKE_FIMOD_REGISTRY_STATE = stateFile;
    process.env.FAKE_FIMOD_CALL_LOG = callLog;
    await vscode.commands.executeCommand("fimod.registryRefresh");
  });

  teardown(async () => {
    delete process.env.FAKE_FIMOD_REGISTRY_STATE;
    delete process.env.FAKE_FIMOD_CALL_LOG;
    testing.registry.setFolderDialog(undefined);
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    await vscode.commands.executeCommand("fimod.registryRefresh");
    await rm(dir, { recursive: true, force: true });
  });

  async function registryCalls(): Promise<string[][]> {
    const text = await readFile(callLog, "utf8").catch(() => "");
    return text
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string[])
      .filter((args) => args[0] === "registry" && args[1] !== "list");
  }

  test("Build Catalog is only offered on local sources", () => {
    const tree = new RegistryTreeProvider();
    assert.strictEqual(tree.getTreeItem({ kind: "source", source: local }).contextValue, "registrySource.local");
    assert.strictEqual(tree.getTreeItem({ kind: "source", source: remote }).contextValue, "registrySource");
  });

  test("Build Catalog on a source builds it by registry name", async () => {
    await vscode.commands.executeCommand("fimod.registryBuildCatalog", { kind: "source", source: local });
    assert.deepStrictEqual(await registryCalls(), [["registry", "build-catalog", "--registry", "team"]]);
  });

  test("Build Catalog from the palette lists local sources only", async () => {
    const pending = vscode.commands.executeCommand("fimod.registryBuildCatalog");
    await acceptUntilDone(pending);
    assert.deepStrictEqual(await registryCalls(), [["registry", "build-catalog", "--registry", "team"]]);
  });

  test("Add Source from a folder suggests the folder name", async () => {
    const folder = path.join(dir, "shared-molds");
    await mkdir(folder);
    testing.registry.setFolderDialog(async () => [vscode.Uri.file(folder)]);
    const pending = vscode.commands.executeCommand("fimod.registryAddSource");
    // Location kind (Local folder… is first), then the prefilled name.
    await acceptUntilDone(pending);
    assert.deepStrictEqual(await registryCalls(), [["registry", "add", "shared-molds", folder]]);
  });

  test("Add Source stops when the folder dialog is cancelled", async () => {
    testing.registry.setFolderDialog(async () => undefined);
    const pending = vscode.commands.executeCommand("fimod.registryAddSource");
    await acceptUntilDone(pending);
    assert.deepStrictEqual(await registryCalls(), []);
  });

  test("Set Priority is prefilled with the current priority", async () => {
    const pending = vscode.commands.executeCommand("fimod.registrySetPriority", { kind: "source", source: local });
    await acceptUntilDone(pending);
    assert.deepStrictEqual(await registryCalls(), [["registry", "set-priority", "team", "7"]]);
  });
});
