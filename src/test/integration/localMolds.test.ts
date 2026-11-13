import * as assert from "assert";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { isMoldContent, extractDocstring, LocalMoldsTreeProvider, createLocalMoldsTree } from "../../localMoldsTree.js";

suite("isMoldContent", () => {
  test("detects def transform(", () => {
    assert.ok(isMoldContent("def transform(data, **_):\n    return data"));
  });

  test("detects # fimod: directive", () => {
    assert.ok(isMoldContent("# fimod: input-format=json\ndef foo(): pass"));
  });

  test("returns false for plain python", () => {
    assert.ok(!isMoldContent("def foo():\n    return 42"));
  });

  test("returns false for empty string", () => {
    assert.ok(!isMoldContent(""));
  });
});

suite("extractDocstring", () => {
  test("extracts triple-double-quoted docstring", () => {
    const doc = extractDocstring('"""First line.\nSecond line."""\n\ndef transform(): pass');
    assert.strictEqual(doc, "First line.");
  });

  test("extracts triple-single-quoted docstring", () => {
    const doc = extractDocstring("'''My mold.'''\ndef transform(): pass");
    assert.strictEqual(doc, "My mold.");
  });

  test("returns undefined when no docstring", () => {
    assert.strictEqual(extractDocstring("def transform(): pass"), undefined);
  });

  test("returns undefined for empty string", () => {
    assert.strictEqual(extractDocstring(""), undefined);
  });

  test("skips leading comments", () => {
    const doc = extractDocstring('# comment\n\n"""The mold."""\ndef transform(): pass');
    assert.strictEqual(doc, "The mold.");
  });
});

suite("LocalMoldsTreeProvider", () => {
  let provider: LocalMoldsTreeProvider;

  suiteSetup(async () => {
    const ext = vscode.extensions.getExtension("pytgaen.fimod-vscode");
    assert.ok(ext, "Extension not found");
    await ext.activate();
    provider = new LocalMoldsTreeProvider();
  });

  test("getChildren() finds upper.py mold in workspace", async () => {
    const nodes = await provider.getChildren();
    assert.ok(Array.isArray(nodes));
    const upper = nodes.find((n) => n.name === "upper");
    assert.ok(upper, 'Expected to find mold named "upper"');
    assert.strictEqual(upper.description, "Uppercase all string values.");
  });

  test("getChildren() includes molds from configured scanPaths", async () => {
    const config = vscode.workspace.getConfiguration("fimod.mold");
    const previous = config.get<string[]>("scanPaths", []);
    const externalDir = path.resolve(__dirname, "../../../tests/fixtures/workspace-mold");

    await config.update("scanPaths", [externalDir], vscode.ConfigurationTarget.Workspace);
    provider.refresh();
    try {
      const nodes = await provider.getChildren();
      const externalUpper = nodes.find((n) => n.uri.fsPath === path.join(externalDir, "upper.py"));
      assert.ok(externalUpper, "Expected to find mold from configured scanPaths");
      assert.strictEqual(externalUpper.relativePath, "workspace-mold/upper.py");
    } finally {
      await config.update("scanPaths", previous, vscode.ConfigurationTarget.Workspace);
      provider.refresh();
    }
  });

  test("getTreeItem() returns correct contextValue", async () => {
    const nodes = await provider.getChildren();
    assert.ok(nodes.length > 0, "No mold nodes found");
    const item = provider.getTreeItem(nodes[0]);
    assert.strictEqual(item.contextValue, "localMold");
    assert.strictEqual(item.command?.command, "fimod.moldShowDetail");
    assert.deepStrictEqual(item.command?.arguments?.[0], {
      name: nodes[0].name,
      localPath: nodes[0].uri.fsPath,
    });
  });

  test("getCachedChildren() returns same array after getChildren()", async () => {
    await provider.getChildren();
    const cached = provider.getCachedChildren();
    assert.ok(cached.length > 0, "Cache should not be empty after getChildren()");
  });

  test("refresh() clears cache", async () => {
    await provider.getChildren();
    provider.refresh();
    assert.deepStrictEqual(provider.getCachedChildren(), []);
  });

  test("obsolete scan after refresh does not repopulate cache", async () => {
    let releaseRead: (() => void) | undefined;
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });

    const slowProvider = new LocalMoldsTreeProvider({
      readFile: async (uri) => {
        if (uri.fsPath.endsWith("upper.py")) {
          await readGate;
        }
        return vscode.workspace.fs.readFile(uri);
      },
    });

    const pending = slowProvider.getChildren();
    slowProvider.refresh();
    releaseRead?.();
    const staleResult = await pending;
    assert.deepStrictEqual(staleResult, []);
    assert.deepStrictEqual(slowProvider.getCachedChildren(), []);
  });

  test("invalid file read is skipped without failing the whole view", async () => {
    const tolerantProvider = new LocalMoldsTreeProvider({
      readFile: async (uri) => {
        if (uri.fsPath.endsWith("upper.py")) {
          throw new Error("simulated read failure");
        }
        return vscode.workspace.fs.readFile(uri);
      },
    });

    const nodes = await tolerantProvider.getChildren();
    assert.ok(Array.isArray(nodes));
    assert.ok(!nodes.some((node) => node.uri.fsPath.endsWith("upper.py")));
  });

  test("configured scanPaths are not starved by a previous external root at MAX_MOLDS", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "fimod-local-molds-"));
    const firstRoot = path.join(tmp, "first-root");
    const secondRoot = path.join(tmp, "second-root");
    await fs.mkdir(firstRoot, { recursive: true });
    await fs.mkdir(secondRoot, { recursive: true });

    await Promise.all(
      Array.from({ length: 500 }, (_, index) =>
        fs.writeFile(
          path.join(firstRoot, `mold-${String(index).padStart(3, "0")}.py`),
          "def transform(data):\n    return data\n",
        ),
      ),
    );
    await fs.writeFile(path.join(secondRoot, "not-starved.py"), "def transform(data):\n    return data\n");

    const config = vscode.workspace.getConfiguration("fimod.mold");
    const previous = config.get<string[]>("scanPaths", []);

    await config.update("scanPaths", [firstRoot, secondRoot], vscode.ConfigurationTarget.Workspace);
    provider.refresh();
    try {
      const nodes = await provider.getChildren();
      assert.ok(nodes.some((node) => node.uri.fsPath === path.join(secondRoot, "not-starved.py")));
    } finally {
      await config.update("scanPaths", previous, vscode.ConfigurationTarget.Workspace);
      provider.refresh();
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  test("a changed file is read again alone, not the whole workspace", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "fimod-local-molds-incremental-"));
    const mold = "def transform(data):\n    return data\n";
    await Promise.all([
      fs.writeFile(path.join(tmp, "alpha.py"), mold),
      fs.writeFile(path.join(tmp, "beta.py"), mold),
      fs.writeFile(path.join(tmp, "helper.py"), "def helper():\n    return 1\n"),
    ]);
    const config = vscode.workspace.getConfiguration("fimod.mold");
    const previous = config.get<string[]>("scanPaths", []);
    await config.update("scanPaths", [tmp], vscode.ConfigurationTarget.Workspace);
    const reads: string[] = [];
    const counting = new LocalMoldsTreeProvider({
      readFile: async (uri) => {
        reads.push(uri.fsPath);
        return vscode.workspace.fs.readFile(uri);
      },
    });
    try {
      const alpha = vscode.Uri.file(path.join(tmp, "alpha.py"));
      const first = await counting.getChildren();
      assert.ok(first.some((node) => node.uri.fsPath === alpha.fsPath));
      assert.ok(reads.length >= 3, `The first scan should read every Python file, read ${reads.length}`);

      // alpha.py stops being a mold: only that file is read again.
      await fs.writeFile(alpha.fsPath, "def helper():\n    return 2\n");
      reads.length = 0;
      counting.fileChanged(alpha, false);
      const second = await counting.getChildren();
      assert.deepStrictEqual(reads, [alpha.fsPath]);
      assert.ok(!second.some((node) => node.uri.fsPath === alpha.fsPath), "alpha.py is no longer a mold");
      assert.ok(second.some((node) => node.uri.fsPath === path.join(tmp, "beta.py")));

      // A new file lists the files again but still reads only the new one.
      const gamma = vscode.Uri.file(path.join(tmp, "gamma.py"));
      await fs.writeFile(gamma.fsPath, mold);
      reads.length = 0;
      counting.fileChanged(gamma, true);
      const third = await counting.getChildren();
      assert.deepStrictEqual(reads, [gamma.fsPath]);
      assert.ok(third.some((node) => node.uri.fsPath === gamma.fsPath));

      reads.length = 0;
      counting.refresh();
      await counting.getChildren();
      assert.ok(reads.length >= 4, "Refresh should read every file again");
    } finally {
      await config.update("scanPaths", previous, vscode.ConfigurationTarget.Workspace);
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  test("a folder with more molds than the view shows says so", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "fimod-local-molds-limit-"));
    await Promise.all(
      Array.from({ length: 501 }, (_, index) =>
        fs.writeFile(
          path.join(tmp, `mold-${String(index).padStart(3, "0")}.py`),
          "def transform(data):\n    return data\n",
        ),
      ),
    );
    const config = vscode.workspace.getConfiguration("fimod.mold");
    const previous = config.get<string[]>("scanPaths", []);
    await config.update("scanPaths", [tmp], vscode.ConfigurationTarget.Workspace);
    const limited = new LocalMoldsTreeProvider();
    const messages: (string | undefined)[] = [];
    limited.onDidChangeLimitMessage((message) => messages.push(message));
    try {
      const nodes = await limited.getChildren();
      assert.strictEqual(nodes.length, 500);
      assert.match(limited.limitMessage ?? "", /^Showing the first 500 of 50\d molds\.$/);
      assert.deepStrictEqual(messages, [limited.limitMessage]);
    } finally {
      await config.update("scanPaths", previous, vscode.ConfigurationTarget.Workspace);
      await fs.rm(tmp, { recursive: true, force: true });
    }
    limited.refresh();
    await limited.getChildren();
    assert.strictEqual(limited.limitMessage, undefined, "The message goes away once under the limit");
  });

  test("createLocalMoldsTree watches external roots and rebuilds after workspace-folder changes", async () => {
    const config = vscode.workspace.getConfiguration("fimod.mold");
    const previous = config.get<string[]>("scanPaths", []);
    const externalDir = path.resolve(__dirname, "../../../tests/fixtures/workspace-mold");
    const originalCreateWatcher = vscode.workspace.createFileSystemWatcher;
    const originalOnDidChangeWorkspaceFolders = vscode.workspace.onDidChangeWorkspaceFolders;
    const watchedPatterns: string[] = [];
    let workspaceFoldersListener: ((event: vscode.WorkspaceFoldersChangeEvent) => unknown) | undefined;

    (
      vscode.workspace as { createFileSystemWatcher: typeof vscode.workspace.createFileSystemWatcher }
    ).createFileSystemWatcher = (globPattern, ignoreCreateEvents, ignoreChangeEvents, ignoreDeleteEvents) => {
      watchedPatterns.push(typeof globPattern === "string" ? globPattern : globPattern.baseUri.fsPath);
      return originalCreateWatcher.call(
        vscode.workspace,
        globPattern,
        ignoreCreateEvents,
        ignoreChangeEvents,
        ignoreDeleteEvents,
      );
    };
    (
      vscode.workspace as { onDidChangeWorkspaceFolders: typeof vscode.workspace.onDidChangeWorkspaceFolders }
    ).onDidChangeWorkspaceFolders = (listener, thisArgs, disposables) => {
      workspaceFoldersListener = (event) => listener.call(thisArgs, event);
      const disposable = new vscode.Disposable(() => {});
      disposables?.push(disposable);
      return disposable;
    };

    await config.update("scanPaths", [externalDir], vscode.ConfigurationTarget.Workspace);
    const subscriptions: vscode.Disposable[] = [];
    try {
      const tree = createLocalMoldsTree({ subscriptions } as vscode.ExtensionContext);
      assert.ok(watchedPatterns.includes(externalDir), "Expected watcher for configured external scanPath");
      await tree.getChildren();
      assert.ok(tree.getCachedChildren().length > 0, "Expected a populated cache before the workspace change");
      const watcherCount = watchedPatterns.length;
      workspaceFoldersListener?.({ added: [], removed: [] });
      assert.ok(watchedPatterns.length > watcherCount, "Expected watchers to rebuild after a workspace-folder change");
      assert.deepStrictEqual(tree.getCachedChildren(), [], "Workspace-folder changes must invalidate the mold cache");
    } finally {
      subscriptions.forEach((disposable) => disposable.dispose());
      (
        vscode.workspace as { createFileSystemWatcher: typeof vscode.workspace.createFileSystemWatcher }
      ).createFileSystemWatcher = originalCreateWatcher;
      (
        vscode.workspace as { onDidChangeWorkspaceFolders: typeof vscode.workspace.onDidChangeWorkspaceFolders }
      ).onDidChangeWorkspaceFolders = originalOnDidChangeWorkspaceFolders;
      await config.update("scanPaths", previous, vscode.ConfigurationTarget.Workspace);
      provider.refresh();
    }
  });
});
