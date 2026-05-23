import * as vscode from "vscode";
import * as path from "node:path";
import * as os from "node:os";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";

// @ts-ignore — esbuild loads .css as text
import hljsCss from "highlight.js/styles/vs2015.min.css";

import { runPlayground } from "./playgroundEngine.js";
import { PlaygroundWatchRunner, type PlaygroundWatchFiles } from "./playgroundWatch.js";
import type { ShapeArgsInput } from "./fimodArgs.js";
import { detectFormat, FORMATS } from "./format.js";
import { invalidateMoldCache } from "./fimod.js";
import { invalidateRegistryCache } from "./registry.js";
import { pickMoldOrExpression } from "./moldPicker.js";
import { getNonce } from "./util.js";
import type { LocalMoldNode, LocalMoldsTreeProvider } from "./localMoldsTree.js";

export interface PlaygroundMoldRef {
  kind: "mold" | "expression";
  cliArg: string;
  displayName: string;
  fsPath?: string;
}

export interface OpenPlaygroundArgs {
  moldRef?: PlaygroundMoldRef;
  inputUri?: vscode.Uri;
}

type PendingChangeKind = "input" | "mold" | "script";

interface LinkedInputSource {
  kind: "file";
  uri: vscode.Uri;
  fsPath: string;
  label: string;
}

interface PlaygroundState {
  mold?: PlaygroundMoldRef;
  inputText: string;
  inputSource?: LinkedInputSource;
  inputSourceLabel?: string;
  inputIsEdited: boolean;
  inlineMode: boolean;
  inlineScript: string;
  inputFormatOverride?: string;
  outputFormatOverride?: string;
  moldArgs: string;
  live: boolean;
  debug: boolean;
  pendingChange?: PendingChangeKind;
  changeGeneration: number;
  lastOutput?: { text: string; format?: string };
}

let currentPanel: vscode.WebviewPanel | undefined;
let state: PlaygroundState = initialState();
let disposables: vscode.Disposable[] = [];
let inputSourceDisposables: vscode.Disposable[] = [];
let moldSourceDisposables: vscode.Disposable[] = [];
let runTimer: NodeJS.Timeout | undefined;
let running = false;
const watchRunner = new PlaygroundWatchRunner();
let localMoldsTreeProvider: LocalMoldsTreeProvider | undefined;

const DEBOUNCE_MS = 200;

function initialState(): PlaygroundState {
  return {
    live: true,
    debug: false,
    moldArgs: "",
    inputText: "",
    inputIsEdited: false,
    inlineMode: false,
    inlineScript: "",
    changeGeneration: 0,
  };
}

export function setPlaygroundLocalMoldsTree(provider: LocalMoldsTreeProvider): void {
  localMoldsTreeProvider = provider;
}

async function getWorkspaceMolds(): Promise<LocalMoldNode[]> {
  return localMoldsTreeProvider ? await localMoldsTreeProvider.getChildren() : [];
}

function normalizedFsPath(fsPath: string): string {
  return path.resolve(fsPath);
}

function isSameFsPath(a: string, b: string): boolean {
  return normalizedFsPath(a) === normalizedFsPath(b);
}

function isSameUriFile(uri: vscode.Uri, fsPath: string): boolean {
  return uri.scheme === "file" && isSameFsPath(uri.fsPath, fsPath);
}

function findOpenTextDocument(fsPath: string): vscode.TextDocument | undefined {
  return vscode.workspace.textDocuments.find((doc) => isSameUriFile(doc.uri, fsPath));
}

function disposeMany(items: vscode.Disposable[]): void {
  for (const item of items) item.dispose();
  items.length = 0;
}

function createSingleFileWatcher(fsPath: string): vscode.FileSystemWatcher {
  return vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(vscode.Uri.file(path.dirname(fsPath)), path.basename(fsPath)),
  );
}

export async function openPlayground(args: OpenPlaygroundArgs): Promise<void> {
  if (args.moldRef) {
    state.mold = args.moldRef;
    if (args.moldRef.kind === "expression") {
      state.inlineMode = true;
      state.inlineScript = args.moldRef.cliArg;
    }
    syncMoldSourceTracking();
  }
  if (args.inputUri) {
    await linkInputFile(args.inputUri);
  }

  if (!currentPanel) {
    currentPanel = vscode.window.createWebviewPanel(
      "fimod.playground",
      "Playground",
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, localResourceRoots: [vscode.Uri.file(path.join(__dirname))] },
    );

    const hljsUri = currentPanel.webview.asWebviewUri(vscode.Uri.file(path.join(__dirname, "hljs.js")));
    const codiconCssUri = currentPanel.webview.asWebviewUri(vscode.Uri.file(path.join(__dirname, "codicon.css")));
    currentPanel.webview.html = buildHtml(currentPanel.webview, hljsUri, codiconCssUri);

    currentPanel.onDidDispose(() => {
      currentPanel = undefined;
      disposeAll();
      state = initialState();
      void watchRunner.stop();
    });

    currentPanel.webview.onDidReceiveMessage(handleMessage);

    disposables.push(
      currentPanel.onDidChangeViewState((e) => {
        if (e.webviewPanel.active && e.webviewPanel.visible) {
          scheduleRun(0);
        }
      }),
    );
  } else {
    currentPanel.reveal(vscode.ViewColumn.Beside, true);
  }

  currentPanel.title = buildTitle();
  await postState();
  scheduleRun(0);
}

function buildTitle(): string {
  const parts: string[] = ["Playground"];
  if (state.mold) parts.push(state.mold.displayName);
  else if (state.inlineMode) parts.push("Inline script");
  if (state.inputSourceLabel) {
    const suffix = state.inputIsEdited ? " (edited)" : "";
    parts.push("← " + state.inputSourceLabel + suffix);
  }
  return parts.join(" ");
}

function disposeAll(): void {
  disposeMany(disposables);
  disposeInputSourceTracking();
  disposeMoldSourceTracking();
  if (runTimer) {
    clearTimeout(runTimer);
    runTimer = undefined;
  }
}

function disposeInputSourceTracking(): void {
  disposeMany(inputSourceDisposables);
}

function disposeMoldSourceTracking(): void {
  disposeMany(moldSourceDisposables);
}

function unlinkInputSource(): void {
  disposeInputSourceTracking();
  state.inputSource = undefined;
}

function scheduleRun(delayMs: number): void {
  if (runTimer) clearTimeout(runTimer);
  runTimer = setTimeout(() => {
    runTimer = undefined;
    void runCurrentMode();
  }, delayMs);
}

async function runCurrentMode(): Promise<void> {
  if (state.live) {
    await runLive();
    return;
  }
  await watchRunner.stop();
  await runOnce();
}

function missingRunStatus(): string | undefined {
  if (state.inlineMode && !state.inlineScript.trim() && !state.inputText)
    return "Enter an inline script and provide input.";
  if (state.inlineMode && !state.inlineScript.trim()) return "Enter an inline script.";
  if (!state.mold && !state.inputText) return "Pick a mold or choose inline script, then provide input.";
  if (!state.mold) return "Pick a mold or choose inline script.";
  if (!state.inputText) return "Provide input (type, paste, or load a file).";
  return undefined;
}

async function postMissingRunStatus(): Promise<boolean> {
  const text = missingRunStatus();
  if (!currentPanel || !text) return false;
  await currentPanel.webview.postMessage({ type: "status", text });
  return true;
}

async function postState(): Promise<void> {
  if (!currentPanel) return;
  await currentPanel.webview.postMessage({
    type: "state",
    mold: state.mold ? { displayName: state.mold.displayName, kind: state.mold.kind } : undefined,
    inputText: state.inputText,
    inputSourceLabel: state.inputSourceLabel,
    inputIsEdited: state.inputIsEdited,
    inlineMode: state.inlineMode,
    inlineScript: state.inlineScript,
    inputFormatOverride: state.inputFormatOverride,
    outputFormatOverride: state.outputFormatOverride,
    moldArgs: state.moldArgs,
    live: state.live,
    debug: state.debug,
    pendingChange: state.pendingChange,
  });
}

async function noteContentChanged(kind: PendingChangeKind): Promise<void> {
  state.changeGeneration++;
  state.pendingChange = kind;
  await postState();

  if (state.live) {
    scheduleRun(DEBOUNCE_MS);
    return;
  }

  const text = changeStatusText(kind);
  await currentPanel?.webview.postMessage({ type: "sourceChanged", text });
}

function changeStatusText(kind: PendingChangeKind): string {
  if (kind === "mold") return "Mold changed. Run to refresh.";
  if (kind === "script") return "Inline script changed. Run to refresh.";
  return "Input changed. Run to refresh.";
}

async function clearPendingChangeIfCurrent(generation: number): Promise<void> {
  if (state.changeGeneration !== generation || !state.pendingChange) return;
  state.pendingChange = undefined;
  await postState();
}

async function linkInputFile(uri: vscode.Uri): Promise<boolean> {
  if (uri.scheme !== "file") return false;

  disposeInputSourceTracking();
  const source: LinkedInputSource = {
    kind: "file",
    uri,
    fsPath: uri.fsPath,
    label: path.basename(uri.fsPath),
  };
  state.inputSource = source;
  state.inputSourceLabel = source.label;
  state.inputIsEdited = false;

  try {
    await refreshLinkedInputSource(source, { initial: true });
  } catch (e) {
    unlinkInputSource();
    state.inputText = "";
    state.inputSourceLabel = undefined;
    void vscode.window.showErrorMessage(`Cannot read input: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }

  trackLinkedInputSource(source);
  return true;
}

async function readLinkedInputText(source: LinkedInputSource): Promise<{ text: string; edited: boolean }> {
  const doc = findOpenTextDocument(source.fsPath);
  if (doc) {
    return { text: doc.getText(), edited: doc.isDirty };
  }

  return { text: await readFile(source.fsPath, "utf-8"), edited: false };
}

async function refreshLinkedInputSource(source: LinkedInputSource, options: { initial?: boolean } = {}): Promise<void> {
  if (!state.inputSource || !isSameFsPath(state.inputSource.fsPath, source.fsPath)) return;

  const previousText = state.inputText;
  const previousEdited = state.inputIsEdited;
  const { text, edited } = await readLinkedInputText(source);
  if (!state.inputSource || !isSameFsPath(state.inputSource.fsPath, source.fsPath)) return;

  state.inputText = text;
  state.inputSourceLabel = source.label;
  state.inputIsEdited = edited;

  if (options.initial) return;

  if (previousText !== text) {
    await noteContentChanged("input");
  } else if (previousEdited !== edited) {
    await postState();
  }
}

function trackLinkedInputSource(source: LinkedInputSource): void {
  disposeInputSourceTracking();

  const refresh = () => {
    void refreshLinkedInputSource(source).catch(async (e) => {
      if (state.inputSource && isSameFsPath(state.inputSource.fsPath, source.fsPath)) {
        state.inputText = "";
        state.inputSourceLabel = source.label;
        state.inputIsEdited = false;
        await noteContentChanged("input");
      }
      const text = `Input file unavailable: ${e instanceof Error ? e.message : String(e)}`;
      await currentPanel?.webview.postMessage({ type: state.live ? "status" : "sourceChanged", text });
    });
  };

  const watcher = createSingleFileWatcher(source.fsPath);
  inputSourceDisposables.push(watcher);
  inputSourceDisposables.push(watcher.onDidCreate((uri) => isSameUriFile(uri, source.fsPath) && refresh()));
  inputSourceDisposables.push(watcher.onDidChange((uri) => isSameUriFile(uri, source.fsPath) && refresh()));
  inputSourceDisposables.push(watcher.onDidDelete((uri) => isSameUriFile(uri, source.fsPath) && refresh()));
  inputSourceDisposables.push(
    vscode.workspace.onDidOpenTextDocument((doc) => isSameUriFile(doc.uri, source.fsPath) && refresh()),
  );
  inputSourceDisposables.push(
    vscode.workspace.onDidCloseTextDocument((doc) => isSameUriFile(doc.uri, source.fsPath) && refresh()),
  );
  inputSourceDisposables.push(
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (!isSameUriFile(event.document.uri, source.fsPath)) return;
      void refreshLinkedInputSource(source);
    }),
  );
}

function currentOpenLocalMold(): { sourcePath: string; content: string } | undefined {
  const moldPath = state.mold?.fsPath;
  if (!moldPath) return undefined;
  const doc = findOpenTextDocument(moldPath);
  return doc ? { sourcePath: moldPath, content: doc.getText() } : undefined;
}

function syncMoldSourceTracking(): void {
  disposeMoldSourceTracking();

  const moldPath = state.mold?.fsPath;
  if (!moldPath) return;

  const onMoldChanged = () => {
    void noteContentChanged("mold");
  };
  const watcher = createSingleFileWatcher(moldPath);
  moldSourceDisposables.push(watcher);
  moldSourceDisposables.push(
    watcher.onDidCreate((uri) => isSameUriFile(uri, moldPath) && !findOpenTextDocument(moldPath) && onMoldChanged()),
  );
  moldSourceDisposables.push(
    watcher.onDidChange((uri) => isSameUriFile(uri, moldPath) && !findOpenTextDocument(moldPath) && onMoldChanged()),
  );
  moldSourceDisposables.push(
    watcher.onDidDelete((uri) => isSameUriFile(uri, moldPath) && !findOpenTextDocument(moldPath) && onMoldChanged()),
  );
  moldSourceDisposables.push(
    vscode.workspace.onDidCloseTextDocument((doc) => isSameUriFile(doc.uri, moldPath) && onMoldChanged()),
  );
  moldSourceDisposables.push(
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (isSameUriFile(event.document.uri, moldPath)) onMoldChanged();
    }),
  );
}

async function runPlaygroundWithCurrentMold(request: ShapeArgsInput & { input: string }) {
  const localMold = currentOpenLocalMold();
  if (!localMold || request.mold !== localMold.sourcePath) {
    return await runPlayground(request);
  }

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "fimod-playground-mold-"));
  const tmpMoldPath = path.join(tmpDir, path.basename(localMold.sourcePath) || "mold.py");
  await writeFile(tmpMoldPath, localMold.content, "utf-8");
  try {
    return await runPlayground({ ...request, mold: tmpMoldPath });
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

function buildWatchFiles(input: string, mold: PlaygroundMoldRef): PlaygroundWatchFiles {
  if (mold.kind === "expression") {
    return { input, inlineScript: { content: mold.cliArg } };
  }
  const localMold = currentOpenLocalMold();
  return localMold ? { input, localMold } : { input };
}

async function runOnce(): Promise<void> {
  if (!currentPanel || running) return;
  if (await postMissingRunStatus()) {
    return;
  }

  const inputText = state.inputText;
  const mold = state.mold;
  if (!mold) return;
  const runGeneration = state.changeGeneration;
  const detected = detectFormat(inputText, "");
  const effectiveInputFormat = state.inputFormatOverride ?? detected;
  const request: ShapeArgsInput & { input: string } = {
    debug: state.debug,
    input: inputText,
    inputFormat: state.inputFormatOverride,
    outputFormat: state.outputFormatOverride,
    moldArgs: state.moldArgs ? state.moldArgs.split("\n") : undefined,
  };
  if (mold.kind === "expression") {
    request.expression = mold.cliArg;
  } else {
    request.mold = mold.cliArg;
  }

  await currentPanel.webview.postMessage({ type: "running" });

  running = true;
  const t0 = Date.now();
  const result = await runPlaygroundWithCurrentMold(request);
  const elapsed = Date.now() - t0;
  running = false;

  if (result.kind === "error") {
    await currentPanel.webview.postMessage({
      type: "error",
      message: result.errorText,
      summary: result.errorSummary,
      details: result.errorDetails,
      lastOutput: state.lastOutput,
      elapsed,
    });
  } else {
    const outFormat = state.outputFormatOverride ?? effectiveInputFormat;
    state.lastOutput = { text: result.output, format: outFormat };
    await currentPanel.webview.postMessage({
      type: "result",
      output: result.output,
      format: outFormat,
      elapsed,
    });
  }
  await clearPendingChangeIfCurrent(runGeneration);
}

async function runLive(): Promise<void> {
  if (!currentPanel) return;
  if (await postMissingRunStatus()) {
    await watchRunner.stop();
    return;
  }

  const mold = state.mold;
  if (!mold) return;

  const inputText = state.inputText;
  const runGeneration = state.changeGeneration;
  const detected = detectFormat(inputText, "");
  const effectiveInputFormat = state.inputFormatOverride ?? detected;
  const effectiveOutputFormat = state.outputFormatOverride ?? effectiveInputFormat;
  const request: ShapeArgsInput = {
    debug: state.debug,
    inputFormat: effectiveInputFormat,
    outputFormat: effectiveOutputFormat,
    moldArgs: state.moldArgs ? state.moldArgs.split("\n") : undefined,
  };
  if (mold.kind === "expression") {
    request.expression = mold.cliArg;
  } else {
    request.mold = mold.cliArg;
  }

  await watchRunner.startOrUpdate(request, buildWatchFiles(inputText, mold), {
    onRunning: async () => {
      if (currentPanel) {
        await currentPanel.webview.postMessage({ type: "running" });
      }
    },
    onResult: async (output, elapsed) => {
      if (!currentPanel) return;
      state.lastOutput = { text: output, format: effectiveOutputFormat };
      await currentPanel.webview.postMessage({
        type: "result",
        output,
        format: effectiveOutputFormat,
        elapsed,
      });
      await clearPendingChangeIfCurrent(runGeneration);
    },
    onError: async (message, elapsed) => {
      if (!currentPanel) return;
      const error = normalizeErrorMessage(message);
      await currentPanel.webview.postMessage({
        type: "error",
        message: error.details,
        summary: error.summary,
        details: error.details,
        lastOutput: state.lastOutput,
        elapsed,
      });
      await clearPendingChangeIfCurrent(runGeneration);
    },
  });
}

function normalizeErrorMessage(message: string): { summary: string; details: string } {
  const details = message.trim() || "Fimod returned an error.";
  const lines = details
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const summary =
    lines.find((line) => !/^\[watch]\s+run #\d+ failed\b/.test(line)) ?? lines[0] ?? "Fimod returned an error.";
  return { summary, details };
}

async function applyStateChange(options: { run: boolean } = { run: true }): Promise<void> {
  if (currentPanel) currentPanel.title = buildTitle();
  await postState();
  if (options.run) scheduleRun(0);
}

async function applyInputChange(): Promise<void> {
  if (currentPanel) currentPanel.title = buildTitle();
  await noteContentChanged("input");
}

async function setInlineScript(value: string): Promise<void> {
  const wasInlineSource = state.mold?.kind === "expression";
  state.inlineMode = true;
  state.inlineScript = value;
  const trimmed = value.trim();
  if (trimmed) {
    state.mold = { kind: "expression", cliArg: value, displayName: "Inline script" };
    disposeMoldSourceTracking();
  } else if (wasInlineSource || state.inlineMode) {
    state.mold = undefined;
  } else {
    await postState();
    return;
  }
  if (currentPanel) currentPanel.title = buildTitle();
  await noteContentChanged("script");
}

async function pickMold(): Promise<void> {
  const pick = await pickMoldOrExpression(await getWorkspaceMolds(), undefined, {
    includeInlineScript: true,
    inlineScriptActive: state.inlineMode,
    placeholder: "Select a transform source, or type a Python expression",
    showShapeOptions: false,
    title: "Fimod Playground",
  });
  if (!pick) return;

  const c = pick.choice;
  if (c.type === "inlineScript") {
    state.inlineMode = true;
    disposeMoldSourceTracking();
    if (state.inlineScript.trim()) {
      state.mold = { kind: "expression", cliArg: state.inlineScript, displayName: "Inline script" };
    } else {
      state.mold = undefined;
    }
    await applyStateChange();
    return;
  }

  if (c.type === "mold") {
    state.inlineMode = false;
    state.mold = { kind: "mold", cliArg: c.name, displayName: c.name };
  } else if (c.type === "localMold") {
    state.inlineMode = false;
    state.mold = {
      kind: "mold",
      cliArg: c.path,
      displayName: path.basename(c.path),
      fsPath: c.path,
    };
  } else {
    state.inlineMode = true;
    state.mold = { kind: "expression", cliArg: c.expr, displayName: `expr: ${c.expr}` };
    state.inlineScript = c.expr;
  }
  syncMoldSourceTracking();
  await applyStateChange();
}

async function pickInput(): Promise<void> {
  const picked = await vscode.window.showOpenDialog({
    canSelectMany: false,
    openLabel: "Load as Playground input",
  });
  if (!picked || picked.length === 0) return;
  if (!(await linkInputFile(picked[0]))) return;
  await applyInputChange();
}

async function pasteInput(): Promise<void> {
  const text = await vscode.env.clipboard.readText();
  if (!text) return;
  unlinkInputSource();
  state.inputText = text;
  state.inputSourceLabel = "clipboard";
  state.inputIsEdited = false;
  await applyInputChange();
}

async function clearInput(): Promise<void> {
  unlinkInputSource();
  state.inputText = "";
  state.inputSourceLabel = undefined;
  state.inputIsEdited = false;
  await applyInputChange();
}

async function copyOutput(): Promise<void> {
  if (!state.lastOutput) return;
  await vscode.env.clipboard.writeText(state.lastOutput.text);
  void vscode.window.showInformationMessage("Output copied to clipboard.");
}

async function saveOutput(): Promise<void> {
  if (!state.lastOutput) return;
  const ext = state.lastOutput.format ?? "txt";
  const defaultUri = vscode.workspace.workspaceFolders?.[0]
    ? vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, `playground-output.${ext}`)
    : undefined;
  const target = await vscode.window.showSaveDialog({ defaultUri, saveLabel: "Save Playground output" });
  if (!target) return;
  await vscode.workspace.fs.writeFile(target, Buffer.from(state.lastOutput.text, "utf-8"));
  void vscode.window.showInformationMessage(`Saved → ${path.basename(target.fsPath)}`);
}

type InboundMessage =
  | { type: "pickMold" | "pickInput" | "pasteInput" | "clearInput" | "copyOutput" | "saveOutput" | "run" | "refresh" }
  | { type: "editInput" | "setInputFormat" | "setOutputFormat" | "setArgs" | "setInlineScript"; value: string }
  | { type: "toggleLive" | "toggleDebug"; value: boolean };

async function handleMessage(msg: InboundMessage): Promise<void> {
  switch (msg.type) {
    case "pickMold":
      await pickMold();
      break;
    case "pickInput":
      await pickInput();
      break;
    case "pasteInput":
      await pasteInput();
      break;
    case "clearInput":
      await clearInput();
      break;
    case "editInput":
      if (state.inputSource) {
        unlinkInputSource();
        state.inputSourceLabel = "scratchpad";
        state.inputIsEdited = false;
      }
      state.inputText = msg.value ?? "";
      if (state.inputSourceLabel && state.inputSourceLabel !== "scratchpad") {
        state.inputIsEdited = true;
      } else {
        state.inputSourceLabel = "scratchpad";
        state.inputIsEdited = false;
      }
      if (currentPanel) currentPanel.title = buildTitle();
      await noteContentChanged("input");
      break;
    case "copyOutput":
      await copyOutput();
      break;
    case "saveOutput":
      await saveOutput();
      break;
    case "setInputFormat":
      state.inputFormatOverride = msg.value || undefined;
      if (state.live) scheduleRun(DEBOUNCE_MS);
      break;
    case "setOutputFormat":
      state.outputFormatOverride = msg.value || undefined;
      if (state.live) scheduleRun(DEBOUNCE_MS);
      break;
    case "setArgs":
      state.moldArgs = msg.value ?? "";
      if (state.live) scheduleRun(DEBOUNCE_MS);
      break;
    case "setInlineScript":
      await setInlineScript(msg.value ?? "");
      break;
    case "toggleLive":
      state.live = Boolean(msg.value);
      if (state.live) {
        scheduleRun(0);
      } else {
        await watchRunner.stop();
        if (state.pendingChange) {
          await currentPanel?.webview.postMessage({
            type: "sourceChanged",
            text: changeStatusText(state.pendingChange),
          });
        }
      }
      await postState();
      break;
    case "toggleDebug":
      state.debug = Boolean(msg.value);
      if (state.live) scheduleRun(0);
      break;
    case "run":
      scheduleRun(0);
      break;
    case "refresh":
      invalidateRegistryCache();
      invalidateMoldCache();
      scheduleRun(0);
      break;
  }
}

function buildHtml(webview: vscode.Webview, hljsUri: vscode.Uri, codiconCssUri: vscode.Uri): string {
  const nonce = getNonce();
  const formatOptions = [
    '<option value="">auto</option>',
    ...FORMATS.map((f) => `<option value="${f}">${f}</option>`),
  ].join("");
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' ${webview.cspSource}; font-src ${webview.cspSource}; script-src 'nonce-${nonce}' ${webview.cspSource};">
  <script src="${hljsUri}" nonce="${nonce}"></script>
  <link rel="stylesheet" href="${codiconCssUri}">
  <style>${hljsCss}</style>
  <style>
    html, body { height: 100%; margin: 0; }
    body {
      font-family: var(--vscode-font-family);
      color: var(--vscode-editor-foreground);
      background: var(--vscode-editor-background);
      display: flex;
      flex-direction: column;
      height: 100vh;
    }
    body.vscode-dark, body.vscode-high-contrast { color-scheme: dark; }
    body.vscode-light { color-scheme: light; }
    .toolbar {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 12px;
      flex-wrap: wrap;
      border-bottom: 1px solid var(--vscode-widget-border);
    }
    .toolbar button {
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
      border: 1px solid var(--vscode-widget-border);
      padding: 4px 10px;
      font-size: 0.85em;
      cursor: pointer;
      border-radius: 3px;
    }
    .toolbar button { display: inline-flex; align-items: center; gap: 6px; }
    .toolbar button .codicon { font-size: 14px; }
    .pane-header button .codicon { font-size: 14px; vertical-align: middle; }
    .toolbar button:hover { background: var(--vscode-button-secondaryHoverBackground); }
    .toolbar select {
      min-width: 118px;
      height: 30px;
      background: var(--vscode-dropdown-background);
      color: var(--vscode-dropdown-foreground);
      border: 1px solid var(--vscode-dropdown-border, var(--vscode-widget-border));
      padding: 3px 28px 3px 8px;
      font-size: 0.85em;
      border-radius: 3px;
    }
    .toolbar select:focus {
      outline: 1px solid var(--vscode-focusBorder);
      outline-offset: -1px;
    }
    .toolbar select option {
      background: var(--vscode-dropdown-background);
      color: var(--vscode-dropdown-foreground);
    }
    .toolbar select option:checked {
      background: var(--vscode-list-activeSelectionBackground);
      color: var(--vscode-list-activeSelectionForeground);
    }
    .toolbar button.primary {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }
    .toolbar button.primary:hover { background: var(--vscode-button-hoverBackground); }
    .toolbar button.pulse { animation: pulse 1.5s infinite; border-color: var(--vscode-focusBorder); }
    @keyframes pulse {
      0%, 100% { box-shadow: 0 0 0 0 var(--vscode-focusBorder); }
      50% { box-shadow: 0 0 0 4px transparent; }
    }
    .toolbar label { font-size: 0.85em; color: var(--vscode-descriptionForeground); }
    .toolbar .sep { width: 1px; height: 20px; background: var(--vscode-widget-border); }
    .toolbar .spacer { flex: 1; }
    .args-row {
      padding: 8px 12px;
      border-bottom: 1px solid var(--vscode-widget-border);
    }
    .args-label {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-bottom: 4px;
      font-size: 0.75em;
      text-transform: uppercase;
      color: var(--vscode-descriptionForeground);
    }
    .args-row textarea {
      width: 100%;
      min-height: 40px;
      box-sizing: border-box;
      font-family: var(--vscode-editor-font-family);
      font-size: var(--vscode-editor-font-size);
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border);
      padding: 4px 8px;
      resize: vertical;
    }
    #inlineScript {
      min-height: 72px;
    }
    #inlineScript.active-source {
      border-color: var(--vscode-focusBorder);
    }
    .panes {
      flex: 1;
      display: flex;
      min-height: 0;
    }
    .pane {
      flex: 1;
      display: flex;
      flex-direction: column;
      min-width: 0;
      border-right: 1px solid var(--vscode-widget-border);
    }
    .pane:last-child { border-right: none; }
    .pane-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 4px 8px 4px 12px;
      font-size: 0.75em;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--vscode-descriptionForeground);
      background: var(--vscode-editorWidget-background);
      border-bottom: 1px solid var(--vscode-widget-border);
      min-height: 24px;
    }
    .pane-header .label-source {
      text-transform: none;
      letter-spacing: 0;
      font-style: italic;
      opacity: 0.7;
    }
    .pane-header .spacer { flex: 1; }
    .pane-header button {
      background: transparent;
      color: var(--vscode-foreground);
      border: 1px solid transparent;
      padding: 1px 6px;
      font-size: 1em;
      cursor: pointer;
      border-radius: 3px;
    }
    .pane-header button:hover {
      background: var(--vscode-toolbar-hoverBackground);
      border-color: var(--vscode-widget-border);
    }
    .pane-header button.pulse { animation: pulse 1.5s infinite; border-color: var(--vscode-focusBorder); }
    .pane-header button:disabled { opacity: 0.4; cursor: default; }
    .pane-header button:disabled:hover { background: transparent; border-color: transparent; }
    textarea.scratchpad {
      width: 100%;
      height: 100%;
      box-sizing: border-box;
      border: none;
      outline: none;
      resize: none;
      padding: 12px;
      font-family: var(--vscode-editor-font-family);
      font-size: var(--vscode-editor-font-size);
      background: var(--vscode-editor-background);
      color: var(--vscode-editor-foreground);
    }
    .pane-body {
      flex: 1;
      overflow: auto;
      position: relative;
    }
    pre.code {
      margin: 0;
      padding: 12px;
      font-family: var(--vscode-editor-font-family);
      font-size: var(--vscode-editor-font-size);
      white-space: pre-wrap;
      word-wrap: break-word;
      min-height: 100%;
      box-sizing: border-box;
    }
    pre.code.stale { opacity: 0.4; }
    pre.code.placeholder { color: var(--vscode-descriptionForeground); font-style: italic; }
    .error-banner {
      background: var(--vscode-inputValidation-errorBackground);
      color: var(--vscode-inputValidation-errorForeground, var(--vscode-errorForeground));
      border: 1px solid var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground));
      border-left-width: 4px;
      padding: 8px 12px;
      font-family: var(--vscode-editor-font-family);
      font-size: var(--vscode-editor-font-size);
      white-space: pre-wrap;
      word-wrap: break-word;
    }
    .error-title {
      font-family: var(--vscode-font-family);
      font-weight: 600;
      margin-bottom: 4px;
    }
    .error-summary { margin-bottom: 6px; }
    .error-details {
      margin: 0;
      max-height: 180px;
      overflow: auto;
      padding: 6px 8px;
      border: 1px solid var(--vscode-widget-border);
      background: var(--vscode-textCodeBlock-background, var(--vscode-editor-background));
      color: var(--vscode-editor-foreground);
    }
    .error-banner.hidden { display: none; }
    .error-details.hidden { display: none; }
    .status {
      padding: 4px 12px;
      font-size: 0.8em;
      color: var(--vscode-descriptionForeground);
      border-top: 1px solid var(--vscode-widget-border);
      background: var(--vscode-statusBar-background);
      min-height: 20px;
    }
    .args-row.hidden { display: none; }
  </style>
</head>
<body>
  <div class="toolbar">
    <button id="pickMold"><i class="codicon codicon-beaker"></i><span id="moldLabel">Pick mold…</span></button>
    <span class="sep"></span>
    <label>in</label>
    <select id="inputFormat">${formatOptions}</select>
    <label>out</label>
    <select id="outputFormat">${formatOptions}</select>
    <span class="sep"></span>
    <label><input type="checkbox" id="live" checked> Live</label>
    <label><input type="checkbox" id="debug"> Debug</label>
    <button id="run" class="primary"><i class="codicon codicon-play"></i>Run</button>
    <button id="refresh" title="Reload mold from registry / clear caches"><i class="codicon codicon-refresh"></i></button>
  </div>
  <div class="args-row hidden" id="inlineRow">
    <div class="args-label">Inline script (-e)</div>
    <textarea id="inlineScript" placeholder="data or def transform(data, **_): return data" spellcheck="false"></textarea>
  </div>
  <div class="args-row" id="argsRow">
    <div class="args-label">Mold args</div>
    <textarea id="moldArgs" placeholder="Mold args: key=value, one per line (leave empty if none)"></textarea>
  </div>
  <div class="panes">
    <div class="pane">
      <div class="pane-header">
        <span>Input</span>
        <span class="label-source" id="inputSource">scratchpad</span>
        <span class="spacer"></span>
        <button id="pasteInput" title="Paste from clipboard"><i class="codicon codicon-clippy"></i></button>
        <button id="loadInput" title="Load from file…"><i class="codicon codicon-folder-opened"></i></button>
        <button id="clearInput" title="Clear"><i class="codicon codicon-close"></i></button>
      </div>
      <div class="pane-body"><textarea class="scratchpad" id="input" placeholder="Type, paste, or load your input here…" spellcheck="false"></textarea></div>
    </div>
    <div class="pane">
      <div class="pane-header">
        <span>Output</span>
        <span class="spacer"></span>
        <button id="copyOutput" title="Copy to clipboard" disabled><i class="codicon codicon-copy"></i></button>
        <button id="saveOutput" title="Save to file…" disabled><i class="codicon codicon-save"></i></button>
      </div>
      <div class="pane-body">
        <div class="error-banner hidden" id="errorBanner" role="alert">
          <div class="error-title">Transform failed</div>
          <div class="error-summary" id="errorSummary"></div>
          <pre class="error-details hidden" id="errorDetails"></pre>
        </div>
        <pre class="code placeholder" id="output">No output yet.</pre>
      </div>
    </div>
  </div>
  <div class="status" id="status">Idle.</div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const $ = (id) => document.getElementById(id);

    function highlight(el, text, format) {
      el.classList.remove('placeholder');
      const lang = format && hljs.getLanguage(format) ? format : null;
      if (lang) {
        el.innerHTML = '<code>' + hljs.highlight(text, { language: lang }).value + '</code>';
      } else {
        el.textContent = text;
      }
    }

    $('pickMold').addEventListener('click', () => vscode.postMessage({ type: 'pickMold' }));
    $('pasteInput').addEventListener('click', () => vscode.postMessage({ type: 'pasteInput' }));
    $('loadInput').addEventListener('click', () => vscode.postMessage({ type: 'pickInput' }));
    $('clearInput').addEventListener('click', () => vscode.postMessage({ type: 'clearInput' }));
    $('copyOutput').addEventListener('click', () => vscode.postMessage({ type: 'copyOutput' }));
    $('saveOutput').addEventListener('click', () => vscode.postMessage({ type: 'saveOutput' }));
    $('inputFormat').addEventListener('change', (e) => vscode.postMessage({ type: 'setInputFormat', value: e.target.value }));
    $('outputFormat').addEventListener('change', (e) => vscode.postMessage({ type: 'setOutputFormat', value: e.target.value }));
    $('live').addEventListener('change', (e) => vscode.postMessage({ type: 'toggleLive', value: e.target.checked }));
    $('debug').addEventListener('change', (e) => vscode.postMessage({ type: 'toggleDebug', value: e.target.checked }));
    $('run').addEventListener('click', () => vscode.postMessage({ type: 'run' }));
    $('refresh').addEventListener('click', () => vscode.postMessage({ type: 'refresh' }));

    let argsTimer;
    $('moldArgs').addEventListener('input', (e) => {
      clearTimeout(argsTimer);
      const value = e.target.value;
      argsTimer = setTimeout(() => vscode.postMessage({ type: 'setArgs', value }), 250);
    });

    let inlineTimer;
    $('inlineScript').addEventListener('input', (e) => {
      clearTimeout(inlineTimer);
      const value = e.target.value;
      inlineTimer = setTimeout(() => vscode.postMessage({ type: 'setInlineScript', value }), 250);
    });

    let inputTimer;
    $('input').addEventListener('input', (e) => {
      clearTimeout(inputTimer);
      const value = e.target.value;
      inputTimer = setTimeout(() => vscode.postMessage({ type: 'editInput', value }), 250);
    });

    function setOutputActionsEnabled(enabled) {
      $('copyOutput').disabled = !enabled;
      $('saveOutput').disabled = !enabled;
    }

    function showTransformError(msg) {
      const summary = msg.summary || msg.message || 'Fimod returned an error.';
      const details = msg.details || msg.message || '';
      $('errorSummary').textContent = summary;
      if (details && details.trim() && details.trim() !== summary.trim()) {
        $('errorDetails').textContent = details;
        $('errorDetails').classList.remove('hidden');
      } else {
        $('errorDetails').textContent = '';
        $('errorDetails').classList.add('hidden');
      }
      $('errorBanner').classList.remove('hidden');
    }

    function changedStatusText(kind) {
      if (kind === 'mold') return 'Mold changed. Run to refresh.';
      if (kind === 'script') return 'Inline script changed. Run to refresh.';
      return 'Input changed. Run to refresh.';
    }

    window.addEventListener('message', (event) => {
      const msg = event.data;
      switch (msg.type) {
        case 'state': {
          $('moldLabel').textContent = msg.mold ? msg.mold.displayName : (msg.inlineMode ? 'Inline script' : 'Pick mold…');
          $('pickMold').classList.toggle('pulse', !msg.mold && !msg.inlineMode);
          {
            const label = msg.inputSourceLabel ?? 'scratchpad';
            $('inputSource').textContent = msg.inputIsEdited ? label + ' (edited)' : label;
          }
          if (document.activeElement !== $('input')) {
            $('input').value = msg.inputText ?? '';
          }
          const empty = !msg.inputText;
          $('pasteInput').classList.toggle('pulse', empty);
          $('loadInput').classList.toggle('pulse', empty);
          $('inputFormat').value = msg.inputFormatOverride ?? '';
          $('outputFormat').value = msg.outputFormatOverride ?? '';
          $('live').checked = msg.live;
          $('debug').checked = msg.debug;
          $('inlineRow').classList.toggle('hidden', !msg.inlineMode);
          $('run').classList.toggle('pulse', Boolean(msg.pendingChange) && !msg.live);
          if (msg.pendingChange && !msg.live) {
            $('status').classList.remove('running');
            $('status').textContent = changedStatusText(msg.pendingChange);
          }
          if (document.activeElement !== $('inlineScript')) {
            $('inlineScript').value = msg.inlineScript ?? '';
          }
          $('inlineScript').classList.toggle('active-source', Boolean(msg.inlineMode));
          if (document.activeElement !== $('moldArgs')) {
            $('moldArgs').value = msg.moldArgs ?? '';
          }
          break;
        }
        case 'running':
          $('run').classList.remove('pulse');
          $('status').textContent = 'Running...';
          $('status').classList.add('running');
          break;
        case 'result': {
          $('run').classList.remove('pulse');
          $('errorBanner').classList.add('hidden');
          $('output').classList.remove('stale');
          highlight($('output'), msg.output, msg.format);
          setOutputActionsEnabled(true);
          $('status').classList.remove('running');
          $('status').textContent = '✓ ' + msg.elapsed + 'ms';
          break;
        }
        case 'error': {
          $('run').classList.remove('pulse');
          showTransformError(msg);
          if (msg.lastOutput) {
            highlight($('output'), msg.lastOutput.text, msg.lastOutput.format);
            $('output').classList.add('stale');
            setOutputActionsEnabled(true);
          } else {
            $('output').textContent = '(no previous output)';
            $('output').classList.add('placeholder');
            $('output').classList.remove('stale');
            setOutputActionsEnabled(false);
          }
          $('status').classList.remove('running');
          $('status').textContent = msg.elapsed != null ? 'Transform failed in ' + msg.elapsed + 'ms' : 'Transform failed';
          break;
        }
        case 'sourceChanged':
          $('status').classList.remove('running');
          $('status').textContent = msg.text;
          $('run').classList.add('pulse');
          if (!$('output').classList.contains('placeholder')) {
            $('output').classList.add('stale');
          }
          break;
        case 'status':
          $('run').classList.remove('pulse');
          $('errorBanner').classList.add('hidden');
          $('status').classList.remove('running');
          $('status').textContent = msg.text;
          break;
      }
    });
  </script>
</body>
</html>`;
}
