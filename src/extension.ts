import * as vscode from "vscode";
import { initOutputChannel, getOutputChannel, setExtensionContext } from "./fimod.js";
import { disposeStatusBar, initStatusBar, refreshVersion } from "./statusBar.js";
import { ensureBinary, downloadBinary, checkForUpdates } from "./binary.js";
import {
  shape,
  previewProvider,
  resolveShapePreview,
  setLocalMoldsTree,
  setShapeSaveDialogForTesting,
} from "./shape.js";
import type { ShapeOptions } from "./shape.js";
import { initHistory, rememberChoice, type PickResult } from "./moldPicker.js";
import { initMoldArgMemory } from "./moldArgsPrompt.js";
import { createRegistryTree } from "./registryTree.js";
import { createLocalMoldsTree } from "./localMoldsTree.js";
import { setRegistryFolderDialogForTesting } from "./registryForms.js";
import { registerCommands } from "./commands.js";
import { createMoldCodeLensProvider } from "./moldCodeLens.js";
import { createClaymationTestingApi, disposeClaymation, type ClaymationTestingApi } from "./claymationPanel.js";
import { createMoldDetailTestingApi, type MoldDetailTestingApi } from "./moldDetail.js";
import { createPlaygroundTestingApi, type PlaygroundTestingApi } from "./playgroundPanel.js";

export interface FimodExtensionApi {
  testing?: {
    claymation: ClaymationTestingApi;
    moldDetail: MoldDetailTestingApi;
    playground: PlaygroundTestingApi;
    registry: {
      setFolderDialog(
        dialog: ((options: vscode.OpenDialogOptions) => Thenable<vscode.Uri[] | undefined>) | undefined,
      ): void;
    };
    shape: {
      rememberChoice(choice: PickResult["choice"]): void;
      setSaveDialog(choose: (() => Promise<vscode.Uri | undefined>) | undefined): void;
    };
  };
}

let activationGeneration = 0;

export function activate(ctx: vscode.ExtensionContext): FimodExtensionApi {
  const generation = ++activationGeneration;
  setExtensionContext(ctx);
  initOutputChannel(ctx);
  initHistory(ctx.globalState);
  initMoldArgMemory(ctx.globalState);

  // Phase 1 — Shape
  ctx.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider("fimod-preview", previewProvider),
    vscode.commands.registerCommand("fimod.shape", (fileUri?: vscode.Uri, options?: ShapeOptions) =>
      shape(fileUri, options),
    ),
    vscode.commands.registerCommand("fimod.shapeApply", () => resolveShapePreview("apply")),
    vscode.commands.registerCommand("fimod.shapeSaveToNewFile", () => resolveShapePreview("newFile")),
    vscode.commands.registerCommand("fimod.shapeDiscard", () => resolveShapePreview("discard")),
    vscode.commands.registerCommand("fimod.downloadBinary", async () => {
      try {
        await downloadBinary(ctx);
        await refreshVersion();
      } catch (e) {
        void vscode.window.showErrorMessage(`Fimod download failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }),
  );

  // Phase 2 — Registry & Molds Browser
  const registryTree = createRegistryTree(ctx);
  const localMoldsTree = createLocalMoldsTree(ctx);
  setLocalMoldsTree(localMoldsTree);
  registerCommands(ctx, registryTree, localMoldsTree);
  const moldCodeLens = createMoldCodeLensProvider(ctx);
  ctx.subscriptions.push(
    moldCodeLens,
    vscode.languages.registerCodeLensProvider({ language: "python", scheme: "file" }, moldCodeLens),
  );

  // Ensure binary is available, then init status bar
  void ensureBinary(ctx)
    .catch((err) => {
      if (generation === activationGeneration) getOutputChannel().appendLine(`Binary check failed: ${err}`);
      return false;
    })
    .then(async () => {
      if (generation !== activationGeneration) return;
      await initStatusBar(ctx).catch((err) => {
        getOutputChannel().appendLine(`Status bar init failed: ${err}`);
      });
      if (generation !== activationGeneration) {
        disposeStatusBar();
        return;
      }
      void checkForUpdates(ctx);
    });

  return ctx.extensionMode === vscode.ExtensionMode.Test
    ? {
        testing: {
          claymation: createClaymationTestingApi(),
          moldDetail: createMoldDetailTestingApi(),
          playground: createPlaygroundTestingApi(),
          registry: { setFolderDialog: setRegistryFolderDialogForTesting },
          shape: { rememberChoice, setSaveDialog: setShapeSaveDialogForTesting },
        },
      }
    : {};
}

export function deactivate(): void {
  activationGeneration++;
  disposeStatusBar();
  disposeClaymation();
}
