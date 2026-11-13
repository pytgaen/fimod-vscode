import * as vscode from "vscode";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { formatFimodErrorMessage, getOutputChannel, logStderr, runFimod, type FimodResult } from "./fimod.js";
import { detectFormat, pickOutputFormatOrCustom } from "./format.js";
import {
  pickMoldOrExpression,
  pickMoldOrExpressionNew,
  pickMoldOrExpressionWizard,
  type PickResult,
} from "./moldPicker.js";
import { buildShapeArgs } from "./fimodArgs.js";
import { promptMoldArgs } from "./moldArgsPrompt.js";
import { fimodShapeDebugEnabled } from "./settings.js";
import type { LocalMoldsTreeProvider } from "./localMoldsTree.js";

const FILE_MODE_THRESHOLD = 20 * 1024 * 1024; // 20 Mo

const previewContents = new Map<string, string>();
export const previewProvider: vscode.TextDocumentContentProvider = {
  provideTextDocumentContent(uri) {
    return previewContents.get(uri.path) ?? "";
  },
};

let localMoldsTreeProvider: LocalMoldsTreeProvider | undefined;

export function setLocalMoldsTree(provider: LocalMoldsTreeProvider): void {
  localMoldsTreeProvider = provider;
}

export interface ShapeOptions {
  choice?: PickResult["choice"];
  preview?: boolean;
  chooseFormats?: boolean;
  inputFormat?: string;
  outputFormat?: string;
  picker?: "default" | "new" | "wizard";
  /** Text to prefill in the picker, for example an expression to fix after a failure. */
  initialValue?: string;
  /** `name=value` pairs for `--arg`; when set, the declared arguments are not prompted. */
  moldArgs?: string[];
}

function defaultPreview(): boolean {
  return vscode.workspace.getConfiguration("fimod.shape").get<boolean>("preview", true);
}

function defaultChooseFormats(): boolean {
  return vscode.workspace.getConfiguration("fimod.shape").get<string>("formatDetection", "auto") === "manual";
}

/**
 * Report a failed transform. A failed expression offers to reopen the picker with
 * the expression prefilled, so a typo can be fixed without retyping everything.
 */
function reportTransformFailure(result: FimodResult, choice: PickResult["choice"]): boolean {
  logStderr(result);
  if (result.exitCode === 0) return false;
  const message = formatFimodErrorMessage("Fimod transform failed", result);
  const actions = choice.type === "expression" ? ["Edit Expression", "Show Output"] : ["Show Output"];
  void vscode.window.showErrorMessage(message, ...actions).then((action) => {
    if (action === "Edit Expression" && choice.type === "expression") {
      void vscode.commands.executeCommand("fimod.shape", undefined, { initialValue: choice.expr });
    } else if (action === "Show Output") {
      getOutputChannel().show();
    }
  });
  return true;
}

export async function shape(fileUri?: vscode.Uri, options?: ShapeOptions): Promise<void> {
  if (fileUri) {
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(fileUri));
  }

  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showInformationMessage("No active editor.");
    return;
  }

  const selection = editor.selection;
  const documentVersion = editor.document.version;
  const text = selection.isEmpty ? editor.document.getText() : editor.document.getText(selection);

  if (!text.trim()) {
    vscode.window.showInformationMessage("Nothing to transform (empty selection/document).");
    return;
  }

  const documentUri = editor.document.uri;
  const detected = detectFormat(
    text,
    editor.document.languageId,
    documentUri.scheme === "file" ? documentUri.fsPath : undefined,
  );

  // Not awaited: the picker opens at once and lists workspace molds when the scan ends.
  const localMolds = localMoldsTreeProvider ? localMoldsTreeProvider.getChildren() : [];
  const pick = options?.choice
    ? {
        choice: options.choice,
        preview: options.preview ?? defaultPreview(),
        chooseFormats: options.chooseFormats ?? defaultChooseFormats(),
        inputFormat: options.inputFormat,
        outputFormat: options.outputFormat,
      }
    : options?.picker === "new"
      ? await pickMoldOrExpressionNew(localMolds, detected, options.initialValue)
      : options?.picker === "wizard"
        ? await pickMoldOrExpressionWizard(localMolds, detected)
        : await pickMoldOrExpression(await localMolds, detected);
  if (!pick) {
    return;
  }

  let inputFormat = pick.inputFormat ?? detected;
  let outputFormat = pick.outputFormat ?? detected;

  if (pick.chooseFormats) {
    const formatChoice = await pickOutputFormatOrCustom(detected);
    if (!formatChoice) {
      return;
    }
    if (formatChoice.inputFormat) {
      inputFormat = formatChoice.inputFormat;
    }
    outputFormat = formatChoice.outputFormat;
  }

  const moldArgs = options?.moldArgs ?? (await promptMoldArgs(pick.choice));
  if (moldArgs === undefined) {
    return;
  }

  const args = buildShapeArgs({
    debug: fimodShapeDebugEnabled(),
    inputFormat,
    outputFormat,
    moldArgs,
    expression: pick.choice.type === "expression" ? pick.choice.expr : undefined,
    mold:
      pick.choice.type === "localMold" ? pick.choice.path : pick.choice.type === "mold" ? pick.choice.name : undefined,
  });

  let output: string;

  if (Buffer.byteLength(text) > FILE_MODE_THRESHOLD) {
    const tmpDir = os.tmpdir();
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const inputPath = path.join(tmpDir, `fimod-in-${stamp}`);
    const outputPath = path.join(tmpDir, `fimod-out-${stamp}`);
    try {
      await fs.writeFile(inputPath, text);
      args.push("-i", inputPath, "-o", outputPath);
      const result = await runFimod(args);
      if (reportTransformFailure(result, pick.choice)) {
        return;
      }
      output = await fs.readFile(outputPath, "utf-8");
    } finally {
      await fs.unlink(inputPath).catch(() => {});
      await fs.unlink(outputPath).catch(() => {});
    }
  } else {
    const result = await runFimod(args, text);
    if (reportTransformFailure(result, pick.choice)) {
      return;
    }
    output = result.stdout;
  }

  if (!text.endsWith("\n") && output.endsWith("\n")) {
    output = output.slice(0, -1);
  }

  if (pick.preview) {
    previewContents.set("/original", text);
    previewContents.set("/transformed", output);
    try {
      const originalUri = vscode.Uri.parse("fimod-preview:/original");
      const transformedUri = vscode.Uri.parse("fimod-preview:/transformed");

      await vscode.commands.executeCommand("vscode.diff", originalUri, transformedUri, "Fimod: Preview Transform");

      const apply = await vscode.window.showInformationMessage("Apply this transform?", { modal: true }, "Apply");

      await vscode.commands.executeCommand("workbench.action.closeActiveEditor");

      if (apply !== "Apply") {
        return;
      }
    } finally {
      previewContents.clear();
    }
  }

  const activeEditor = await vscode.window.showTextDocument(editor.document, editor.viewColumn);

  if (editor.document.version !== documentVersion) {
    void vscode.window.showWarningMessage(
      "The document changed during the transform. Run Shape again to use the latest content.",
    );
    return;
  }

  const range = selection.isEmpty
    ? new vscode.Range(
        activeEditor.document.positionAt(0),
        activeEditor.document.positionAt(activeEditor.document.getText().length),
      )
    : selection;

  const applied = await activeEditor.edit((editBuilder) => {
    editBuilder.replace(range, output);
  });
  if (!applied) {
    void vscode.window.showWarningMessage("The transform could not be applied. Run Shape again.");
  }
}
