import * as assert from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";

const MOLD = '"""Uppercase."""\n# fimod: arg=label:str?\n\ndef transform(data, **_):\n    return data\n';

suite("Mold CodeLens", () => {
  let root = "";

  suiteSetup(async () => {
    await vscode.extensions.getExtension("pytgaen.fimod-vscode")!.activate();
  });

  setup(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "fimod-codelens-"));
    await mkdir(path.join(root, "molds"));
  });

  teardown(async () => {
    await vscode.workspace
      .getConfiguration("fimod.mold")
      .update("codeLens", undefined, vscode.ConfigurationTarget.Workspace);
    await rm(root, { recursive: true, force: true });
  });

  async function lensesFor(fileName: string, content: string): Promise<{ title: string; line: number }[]> {
    const file = path.join(root, "molds", fileName);
    await writeFile(file, content);
    const uri = vscode.Uri.file(file);
    await vscode.workspace.openTextDocument(uri);
    const lenses =
      (await vscode.commands.executeCommand<vscode.CodeLens[]>("vscode.executeCodeLensProvider", uri)) ?? [];
    return lenses.map((lens) => ({ title: lens.command?.title ?? "", line: lens.range.start.line }));
  }

  test("a mold gets Open in Playground on its def transform line", async () => {
    assert.deepStrictEqual(await lensesFor("upper.py", MOLD), [{ title: "$(beaker) Open in Playground", line: 3 }]);
  });

  test("Run Tests appears when the mold's tests directory exists", async () => {
    // Outside a workspace folder, ${workspaceFolder} is the parent of the mold's directory.
    await mkdir(path.join(root, "tests-molds", "upper"), { recursive: true });
    assert.deepStrictEqual(
      (await lensesFor("upper.py", MOLD)).map((lens) => lens.title),
      ["$(beaker) Open in Playground", "$(beaker) Run Tests"],
    );
  });

  test("plain Python files get no lens", async () => {
    assert.deepStrictEqual(await lensesFor("helper.py", "def helper():\n    return 1\n"), []);
  });

  test("the fimod.mold.codeLens setting hides the lenses", async () => {
    await vscode.workspace
      .getConfiguration("fimod.mold")
      .update("codeLens", false, vscode.ConfigurationTarget.Workspace);
    assert.deepStrictEqual(await lensesFor("upper.py", MOLD), []);
  });
});
