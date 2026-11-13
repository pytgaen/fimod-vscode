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
import { dedentSelection, reindentOutput } from "./indent.js";
import { fimodShapeDebugEnabled } from "./settings.js";
import type { LocalMoldsTreeProvider } from "./localMoldsTree.js";

const FILE_MODE_THRESHOLD = 20 * 1024 * 1024; // 20 Mo

const previewContents = new Map<string, string>();
export const previewProvider: vscode.TextDocumentContentProvider = {
  provideTextDocumentContent(uri) {
    return previewContents.get(uri.path) ?? "";
  },
};

const PREVIEW_CONTEXT_KEY = "fimod.shapePreviewActive";

let previewCounter = 0;
let pendingPreview: { settle(apply: boolean): void } | undefined;

/** Resolve the open Shape preview: called by the ✓ Apply and ✗ Discard title-bar actions. */
export function resolveShapePreview(apply: boolean): void {
  pendingPreview?.settle(apply);
}

function findDiffTab(transformedUri: vscode.Uri): vscode.Tab | undefined {
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      if (tab.input instanceof vscode.TabInputTextDiff && tab.input.modified.toString() === transformedUri.toString()) {
        return tab;
      }
    }
  }
  return undefined;
}

/**
 * Show the transform as a diff and wait for ✓ Apply or ✗ Discard in its title bar.
 * The diff stays scrollable while the user decides; closing it discards. A new
 * preview discards any previous one still open.
 */
async function reviewInDiff(original: string, transformed: string): Promise<boolean> {
  pendingPreview?.settle(false);

  const id = ++previewCounter;
  const originalUri = vscode.Uri.parse(`fimod-preview:/original-${id}`);
  const transformedUri = vscode.Uri.parse(`fimod-preview:/transformed-${id}`);
  previewContents.set(originalUri.path, original);
  previewContents.set(transformedUri.path, transformed);

  let settle!: (apply: boolean) => void;
  const decision = new Promise<boolean>((resolve) => (settle = resolve));
  const entry = { settle };
  pendingPreview = entry;

  const closeListener = vscode.window.tabGroups.onDidChangeTabs((event) => {
    const closed = event.closed.some(
      (tab) =>
        tab.input instanceof vscode.TabInputTextDiff && tab.input.modified.toString() === transformedUri.toString(),
    );
    if (closed) settle(false);
  });

  try {
    await vscode.commands.executeCommand("setContext", PREVIEW_CONTEXT_KEY, true);
    await vscode.commands.executeCommand("vscode.diff", originalUri, transformedUri, "Fimod: Preview Transform");
    vscode.window.setStatusBarMessage("$(check) Apply or $(close) Discard from the Fimod preview title bar", decision);
    return await decision;
  } finally {
    closeListener.dispose();
    if (pendingPreview === entry) {
      pendingPreview = undefined;
      await vscode.commands.executeCommand("setContext", PREVIEW_CONTEXT_KEY, false);
    }
    const tab = findDiffTab(transformedUri);
    if (tab) await vscode.window.tabGroups.close(tab);
    previewContents.delete(originalUri.path);
    previewContents.delete(transformedUri.path);
  }
}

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

  // A block selected inside a larger file is sent without its common indentation,
  // which is put back on the result so the rest of the file keeps its layout.
  const dedented = selection.isEmpty
    ? undefined
    : dedentSelection(text, editor.document.lineAt(selection.start.line).text.slice(0, selection.start.character));
  const input = dedented?.text ?? text;

  let output: string;

  if (Buffer.byteLength(input) > FILE_MODE_THRESHOLD) {
    const tmpDir = os.tmpdir();
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const inputPath = path.join(tmpDir, `fimod-in-${stamp}`);
    const outputPath = path.join(tmpDir, `fimod-out-${stamp}`);
    try {
      await fs.writeFile(inputPath, input);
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
    const result = await runFimod(args, input);
    if (reportTransformFailure(result, pick.choice)) {
      return;
    }
    output = result.stdout;
  }

  if (!text.endsWith("\n") && output.endsWith("\n")) {
    output = output.slice(0, -1);
  }
  if (dedented) {
    output = reindentOutput(output, dedented);
  }

  if (pick.preview && !(await reviewInDiff(text, output))) {
    return;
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
