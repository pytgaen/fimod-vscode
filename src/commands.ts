import * as vscode from "vscode";
import {
  addSource,
  removeSource,
  setPriority,
  buildCatalog,
  runSetup,
  invalidateRegistryCache,
  listSources,
} from "./registry.js";
import { askCatalogTarget, askNewSource, askPriority } from "./registryForms.js";
import * as path from "node:path";
import * as fs from "node:fs";
import { invalidateMoldCache, runFimod, getOutputChannel, logStderr, extractErrorSummary } from "./fimod.js";
import { RegistryTreeProvider, RegistryNode } from "./registryTree.js";
import { LocalMoldsTreeProvider, LocalMoldNode } from "./localMoldsTree.js";
import { showMoldDetailView } from "./moldDetail.js";
import { openPlayground, setPlaygroundLocalMoldsTree } from "./playgroundPanel.js";
import { openClaymation } from "./claymationPanel.js";
import { resolveMoldDetailRef, type MoldDetailCommandArg } from "./moldDetailRef.js";
import { expandMoldTestsDirPattern, qualifyRegistryMoldRef } from "./util.js";

const TESTS_DIR_OVERRIDES_KEY = "fimod.mold.testsDirOverrides";

export function dirExists(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function getTestsDirOverride(ctx: vscode.ExtensionContext, moldFsPath: string): string | undefined {
  const overrides = ctx.workspaceState.get<Record<string, string>>(TESTS_DIR_OVERRIDES_KEY, {});
  return overrides[moldFsPath];
}

async function setTestsDirOverride(ctx: vscode.ExtensionContext, moldFsPath: string, dir: string): Promise<void> {
  const overrides = { ...ctx.workspaceState.get<Record<string, string>>(TESTS_DIR_OVERRIDES_KEY, {}) };
  overrides[moldFsPath] = dir;
  await ctx.workspaceState.update(TESTS_DIR_OVERRIDES_KEY, overrides);
}

export function resolveTestsDir(ctx: vscode.ExtensionContext, moldUri: vscode.Uri): string {
  const override = getTestsDirOverride(ctx, moldUri.fsPath);
  const pattern =
    override ??
    vscode.workspace
      .getConfiguration("fimod.mold")
      .get<string>("testsDirPattern", "${workspaceFolder}/tests-molds/${moldName}");
  const wsFolder =
    vscode.workspace.getWorkspaceFolder(moldUri)?.uri.fsPath ?? path.dirname(path.dirname(moldUri.fsPath));
  return expandMoldTestsDirPattern(pattern, moldUri.fsPath, wsFolder);
}

function canonicalizeDir(dirFsPath: string, moldUri: vscode.Uri): string {
  const wsFolder = vscode.workspace.getWorkspaceFolder(moldUri)?.uri.fsPath;
  if (wsFolder) {
    const rel = path.relative(wsFolder, dirFsPath);
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      return "${workspaceFolder}/" + rel.split(path.sep).join("/");
    }
  }
  return dirFsPath;
}

async function pickTestsDir(ctx: vscode.ExtensionContext, node: LocalMoldNode): Promise<string | undefined> {
  const current = resolveTestsDir(ctx, node.uri);
  const defaultUri = dirExists(current) ? vscode.Uri.file(current) : vscode.Uri.file(path.dirname(node.uri.fsPath));
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    defaultUri,
    openLabel: "Use as tests directory",
  });
  if (!picked || picked.length === 0) return undefined;
  const canonical = canonicalizeDir(picked[0].fsPath, node.uri);
  await setTestsDirOverride(ctx, node.uri.fsPath, canonical);
  return canonical;
}

export function registerCommands(
  ctx: vscode.ExtensionContext,
  registryTree: RegistryTreeProvider,
  localMoldsTree: LocalMoldsTreeProvider,
): void {
  setPlaygroundLocalMoldsTree(localMoldsTree);

  function refreshAll(): void {
    invalidateRegistryCache();
    invalidateMoldCache();
    registryTree.refresh();
    localMoldsTree.refresh();
  }

  ctx.subscriptions.push(
    // --- Registry actions ---

    vscode.commands.registerCommand("fimod.registryRefresh", () => {
      refreshAll();
    }),

    vscode.commands.registerCommand("fimod.registryAddSource", async () => {
      const source = await askNewSource(await listSources());
      if (!source) return;
      if (await addSource(source.name, source.location)) {
        refreshAll();
      }
    }),

    vscode.commands.registerCommand("fimod.registryRemoveSource", async (node?: RegistryNode) => {
      const name = node?.kind === "source" ? node.source.name : undefined;
      if (!name) return;
      const confirm = await vscode.window.showWarningMessage(`Remove source "${name}"?`, { modal: true }, "Remove");
      if (confirm !== "Remove") return;
      if (await removeSource(name)) {
        refreshAll();
      }
    }),

    vscode.commands.registerCommand("fimod.registrySetPriority", async (node?: RegistryNode) => {
      if (node?.kind !== "source") return;
      const priority = await askPriority(node.source);
      if (priority === undefined) return;
      if (await setPriority(node.source.name, priority)) {
        refreshAll();
      }
    }),

    vscode.commands.registerCommand("fimod.registryBuildCatalog", async (node?: RegistryNode) => {
      const target =
        node?.kind === "source" ? { registry: node.source.name } : await askCatalogTarget(await listSources());
      if (!target) return;
      if (await buildCatalog(target)) {
        refreshAll();
        vscode.window.showInformationMessage("Catalog built successfully.");
      }
    }),

    vscode.commands.registerCommand("fimod.registrySetup", async () => {
      if (await runSetup()) {
        refreshAll();
        vscode.window.showInformationMessage("Registry setup complete.");
      }
    }),

    vscode.commands.registerCommand("fimod.registryShowSource", async (node?: RegistryNode) => {
      if (node?.kind !== "source") return;
      const lines = [
        `Name: ${node.source.name}`,
        `Kind: ${node.source.kind}`,
        `Location: ${node.source.location}`,
        `Priority: ${node.source.priority ?? "not set"}`,
      ];
      vscode.window.showInformationMessage(lines.join(" · "));
    }),

    // --- Local molds ---

    vscode.commands.registerCommand("fimod.localMoldsRefresh", () => {
      refreshAll();
    }),

    // --- Mold actions ---

    vscode.commands.registerCommand("fimod.moldOpen", async (node?: LocalMoldNode) => {
      if (!node) return;
      const doc = await vscode.workspace.openTextDocument(node.uri);
      await vscode.window.showTextDocument(doc);
    }),

    vscode.commands.registerCommand("fimod.moldRun", async (node?: LocalMoldNode) => {
      if (!node) return;
      const fileUri = await vscode.window.showOpenDialog({
        canSelectMany: false,
        openLabel: "Select input file",
      });
      if (!fileUri || fileUri.length === 0) return;
      await vscode.commands.executeCommand("fimod.shape", fileUri[0], {
        choice: { type: "localMold", name: node.relativePath, path: node.uri.fsPath },
      });
    }),

    vscode.commands.registerCommand("fimod.moldTest", async (node?: LocalMoldNode) => {
      if (!node) return;
      const moldPath = node.uri.fsPath;
      let testsDir = resolveTestsDir(ctx, node.uri);

      if (!dirExists(testsDir)) {
        const choice = await vscode.window.showErrorMessage(`Tests directory not found: ${testsDir}`, "Set Directory");
        if (choice !== "Set Directory") return;
        const picked = await pickTestsDir(ctx, node);
        if (!picked) return;
        testsDir = resolveTestsDir(ctx, node.uri);
      }

      const result = await runFimod(["mold", "test", moldPath, testsDir]);
      logStderr(result);
      if (result.exitCode === 0) {
        vscode.window.showInformationMessage(`Tests passed for "${node.name}".`);
      } else {
        const summary = extractErrorSummary(result);
        const isMissingDir = /Not a directory|No such file/i.test(summary);
        const buttons = isMissingDir ? ["Set Directory", "Show Output"] : ["Show Output"];
        const choice = await vscode.window.showErrorMessage(`Tests failed for "${node.name}": ${summary}`, ...buttons);
        if (choice === "Set Directory") {
          const picked = await pickTestsDir(ctx, node);
          if (picked) {
            await vscode.commands.executeCommand("fimod.moldTest", node);
          }
        } else if (choice === "Show Output") {
          getOutputChannel().show();
        }
      }
    }),

    vscode.commands.registerCommand("fimod.moldShowDetail", async (arg?: MoldDetailCommandArg) => {
      const ref = resolveMoldDetailRef(arg);
      if (!ref) return;
      await showMoldDetailView(ref);
    }),

    vscode.commands.registerCommand("fimod.localMoldsSettings", () => {
      void vscode.commands.executeCommand("workbench.action.openSettings", "fimod.mold");
    }),

    vscode.commands.registerCommand("fimod.moldSetTestsDir", async (node?: LocalMoldNode) => {
      if (!node) return;
      const picked = await pickTestsDir(ctx, node);
      if (picked) {
        vscode.window.showInformationMessage(`Tests directory for "${node.name}" → ${picked}`);
      }
    }),

    // --- Claymation ---

    vscode.commands.registerCommand("fimod.claymation.open", async (arg?: vscode.Uri) => {
      await openClaymation(arg);
    }),

    // --- Phase 3 — Playground ---

    vscode.commands.registerCommand("fimod.playground", async (arg?: vscode.Uri | LocalMoldNode | RegistryNode) => {
      if (arg && typeof arg === "object" && "kind" in arg && arg.kind === "mold" && "mold" in arg) {
        await openPlayground({
          moldRef: {
            kind: "mold",
            cliArg: qualifyRegistryMoldRef(arg.mold.name, arg.mold.registry || arg.sourceName),
            displayName: arg.mold.name,
          },
        });
        return;
      }

      let uri: vscode.Uri | undefined;
      if (arg instanceof vscode.Uri) {
        uri = arg;
      } else if (arg && (arg as LocalMoldNode).uri instanceof vscode.Uri) {
        uri = (arg as LocalMoldNode).uri;
      } else {
        uri = vscode.window.activeTextEditor?.document.uri;
      }

      if (!uri || uri.scheme !== "file") {
        await openPlayground({});
        return;
      }

      if (uri.fsPath.endsWith(".py")) {
        await openPlayground({
          moldRef: {
            kind: "mold",
            cliArg: uri.fsPath,
            displayName: path.basename(uri.fsPath),
            fsPath: uri.fsPath,
          },
        });
      } else {
        await openPlayground({ inputUri: uri });
      }
    }),
  );
}
