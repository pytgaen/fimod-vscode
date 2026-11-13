import * as vscode from "vscode";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { formatFimodErrorMessage, getOutputChannel, logStderr, runFimod, type FimodResult } from "./fimod.js";
import { detectFormat, fileExtensionForFormat } from "./formatDetect.js";
import { pickShapeChoice, type PickResult } from "./moldPicker.js";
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
const PREVIEW_CONVERTS_CONTEXT_KEY = "fimod.shapePreviewConverts";

/** What the user chose in the preview diff. */
export type PreviewDecision = "apply" | "newFile" | "discard";

let previewCounter = 0;
let pendingPreview: { settle(decision: PreviewDecision): void; offersNewFile: boolean } | undefined;

/** Resolve the open Shape preview: called by the title-bar actions of the diff. */
export function resolveShapePreview(decision: PreviewDecision): void {
  if (!pendingPreview) return;
  if (decision === "newFile" && !pendingPreview.offersNewFile) return;
  pendingPreview.settle(decision);
}

let saveDialogForTesting: (() => Promise<vscode.Uri | undefined>) | undefined;

/** Replace the save dialog of "Save to New File" (tests only: a native dialog cannot be answered). */
export function setShapeSaveDialogForTesting(choose: (() => Promise<vscode.Uri | undefined>) | undefined): void {
  saveDialogForTesting = choose;
}

/**
 * Write a converted result to a new file next to the source, named after it with
 * the output format's extension, then open it. Cancelling the dialog does nothing.
 */
async function saveToNewFile(output: string, outputFormat: string | undefined, source: vscode.Uri): Promise<void> {
  const name = `${source.scheme === "file" ? path.parse(source.fsPath).name : "shape-output"}.${fileExtensionForFormat(outputFormat)}`;
  const folder =
    source.scheme === "file"
      ? vscode.Uri.file(path.dirname(source.fsPath))
      : vscode.workspace.workspaceFolders?.[0]?.uri;
  const defaultUri = folder ? vscode.Uri.joinPath(folder, name) : undefined;
  const target = saveDialogForTesting
    ? await saveDialogForTesting()
    : await vscode.window.showSaveDialog({ defaultUri, saveLabel: "Save Fimod output" });
  if (!target) return;
  await vscode.workspace.fs.writeFile(target, Buffer.from(output, "utf-8"));
  await vscode.window.showTextDocument(target, { preview: false });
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
 * Show the transform as a diff and wait for a decision in its title bar: ✓ Apply,
 * ✗ Discard, and, when the format changes, ⊕ Save to New File. The diff stays
 * scrollable while the user decides; closing it discards. A new preview discards
 * any previous one still open.
 */
async function reviewInDiff(original: string, transformed: string, offersNewFile: boolean): Promise<PreviewDecision> {
  pendingPreview?.settle("discard");

  const id = ++previewCounter;
  const originalUri = vscode.Uri.parse(`fimod-preview:/original-${id}`);
  const transformedUri = vscode.Uri.parse(`fimod-preview:/transformed-${id}`);
  previewContents.set(originalUri.path, original);
  previewContents.set(transformedUri.path, transformed);

  let settle!: (decision: PreviewDecision) => void;
  const decision = new Promise<PreviewDecision>((resolve) => (settle = resolve));
  const entry = { settle, offersNewFile };
  pendingPreview = entry;

  const closeListener = vscode.window.tabGroups.onDidChangeTabs((event) => {
    const closed = event.closed.some(
      (tab) =>
        tab.input instanceof vscode.TabInputTextDiff && tab.input.modified.toString() === transformedUri.toString(),
    );
    if (closed) settle("discard");
  });

  try {
    await vscode.commands.executeCommand("setContext", PREVIEW_CONVERTS_CONTEXT_KEY, offersNewFile);
    await vscode.commands.executeCommand("setContext", PREVIEW_CONTEXT_KEY, true);
    await vscode.commands.executeCommand("vscode.diff", originalUri, transformedUri, "Fimod: Preview Transform");
    vscode.window.setStatusBarMessage("$(check) Apply or $(close) Discard from the Fimod preview title bar", decision);
    return await decision;
  } finally {
    closeListener.dispose();
    if (pendingPreview === entry) {
      pendingPreview = undefined;
      await vscode.commands.executeCommand("setContext", PREVIEW_CONTEXT_KEY, false);
      await vscode.commands.executeCommand("setContext", PREVIEW_CONVERTS_CONTEXT_KEY, false);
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
  inputFormat?: string;
  outputFormat?: string;
  /** Text to prefill in the picker, for example an expression to fix after a failure. */
  initialValue?: string;
  /** `name=value` pairs for `--arg`; when set, the declared arguments are not prompted. */
  moldArgs?: string[];
}

function defaultPreview(): boolean {
  return vscode.workspace.getConfiguration("fimod.shape").get<boolean>("preview", true);
}

/**
 * Report a failed transform. A failed expression offers to reopen the picker with
 * the expression prefilled, so a typo can be fixed without retyping everything.
 */
function reportTransformFailure(result: FimodResult, choice: PickResult["choice"]): boolean {
  logStderr(result);
  // The data goes to the `-o` file, so stdout only carries the mold's print() output.
  const printed = result.stdout.trimEnd();
  if (printed) getOutputChannel().appendLine(printed);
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
        inputFormat: options.inputFormat,
        outputFormat: options.outputFormat,
      }
    : await pickShapeChoice(localMolds, detected, options?.initialValue);
  if (!pick) {
    return;
  }

  const inputFormat = pick.inputFormat ?? detected;
  const outputFormat = pick.outputFormat ?? detected;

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

  // fimod writes the result to a file: stdout is capped by execFile's maxBuffer,
  // and a small input can produce a much larger output (pretty-printing, YAML).
  let output: string;
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "fimod-shape-"));
  try {
    const outputPath = path.join(workDir, "output");
    let stdin: string | undefined = input;
    if (Buffer.byteLength(input) > FILE_MODE_THRESHOLD) {
      const inputPath = path.join(workDir, "input");
      await fs.writeFile(inputPath, input);
      args.push("-i", inputPath);
      stdin = undefined;
    }
    args.push("-o", outputPath);
    const result = await runFimod(args, stdin);
    if (reportTransformFailure(result, pick.choice)) {
      return;
    }
    output = await fs.readFile(outputPath, "utf-8");
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }

  // A new file gets fimod's output as is; the document gets it fitted to the selection.
  const fileOutput = output;
  if (!text.endsWith("\n") && output.endsWith("\n")) {
    output = output.slice(0, -1);
  }
  if (dedented) {
    output = reindentOutput(output, dedented);
  }

  if (pick.preview) {
    // Replacing a JSON document with YAML in place rarely makes sense: offer a new file.
    const converts = Boolean(inputFormat && outputFormat && inputFormat !== outputFormat);
    const decision = await reviewInDiff(text, output, converts);
    if (decision === "discard") return;
    if (decision === "newFile") {
      await saveToNewFile(fileOutput, outputFormat, editor.document.uri);
      return;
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
