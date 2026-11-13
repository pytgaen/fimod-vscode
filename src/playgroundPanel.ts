import * as vscode from "vscode";
import * as path from "node:path";
import { readFile } from "node:fs/promises";

import { buildPlaygroundHtml } from "./playgroundView.js";

import { runPlayground, type PlaygroundRunRequest } from "./playgroundEngine.js";
import { PlaygroundWatchRunner, type PlaygroundWatchFiles } from "./playgroundWatch.js";
import type { ShapeArgsInput } from "./fimodArgs.js";
import { detectFormat, fileExtensionForFormat, languageForFormat } from "./formatDetect.js";
import { stderrCause } from "./stderr.js";
import { invalidateMoldCache } from "./fimod.js";
import { invalidateRegistryCache } from "./registry.js";
import { pickMoldOrExpression } from "./moldPicker.js";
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
  preserveFocus?: boolean;
}

export interface PlaygroundTestingSnapshot {
  hasPanel: boolean;
  active: boolean;
  inlineMode: boolean;
  live: boolean;
  pendingChange?: PendingChangeKind;
  executionGeneration: number;
  /** Fields of the last `state` message posted to the webview. */
  lastStateFields?: string[];
  title?: string;
  mold?: PlaygroundMoldRef;
  lastOutput?: { text: string; format?: string };
}

/** What the webview reported it displays (test mode only). */
export interface PlaygroundRenderedSnapshot {
  output: string;
  highlighted: boolean;
  notice: string;
  /** Mold messages shown under the output, one per line. */
  messages: string[];
  /** Field state after a simulated key press. */
  field?: { value: string; selectionStart: number; selectionEnd: number };
}

export interface PlaygroundKeyPress {
  target: "input" | "inlineScript" | "moldArgs";
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  /** Text typed into the field first, with the selection to set. */
  value?: string;
  selectionStart?: number;
  selectionEnd?: number;
}

export interface PlaygroundTestingApi {
  getSnapshot(): PlaygroundTestingSnapshot;
  getRendered(): PlaygroundRenderedSnapshot | undefined;
  openOutputInEditor(): Promise<void>;
  pressKey(press: PlaygroundKeyPress): Promise<void>;
  /** Ask the webview to report what it currently displays. */
  requestRendered(): Promise<void>;
  viewColumn(): vscode.ViewColumn | undefined;
  open(args: OpenPlaygroundArgs): Promise<void>;
  setLive(value: boolean): Promise<void>;
  setInput(value: string): Promise<void>;
  setOutputFormat(value: string): Promise<void>;
  run(): Promise<void>;
  dispose(): void;
}

type PendingChangeKind = "input" | "mold" | "script" | "options";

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
let executionGeneration = 0;
let openGeneration = 0;
let inputLoadGeneration = 0;
let nonLiveRunController: AbortController | undefined;
const watchRunner = new PlaygroundWatchRunner();
let localMoldsTreeProvider: LocalMoldsTreeProvider | undefined;
let playgroundTestingEnabled = false;
let lastRendered: PlaygroundRenderedSnapshot | undefined;
let lastStateFields: string[] | undefined;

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

export function createPlaygroundTestingApi(): PlaygroundTestingApi {
  playgroundTestingEnabled = true;
  return {
    getRendered: () => (lastRendered ? { ...lastRendered } : undefined),
    openOutputInEditor: () => handleMessage({ type: "openOutput" }),
    requestRendered: async () => {
      lastRendered = undefined;
      await currentPanel?.webview.postMessage({ type: "testPing" });
    },
    viewColumn: () => currentPanel?.viewColumn,
    pressKey: async (press) => {
      lastRendered = undefined;
      await currentPanel?.webview.postMessage({ type: "testKey", ...press });
    },
    getSnapshot: () => ({
      hasPanel: currentPanel !== undefined,
      active: currentPanel?.active ?? false,
      inlineMode: state.inlineMode,
      live: state.live,
      pendingChange: state.pendingChange,
      executionGeneration,
      lastStateFields,
      title: currentPanel?.title,
      mold: state.mold ? { ...state.mold } : undefined,
      lastOutput: state.lastOutput ? { ...state.lastOutput } : undefined,
    }),
    open: openPlayground,
    setLive: (value) => handleMessage({ type: "toggleLive", value }),
    setInput: (value) => handleMessage({ type: "editInput", value }),
    setOutputFormat: (value) => handleMessage({ type: "setOutputFormat", value }),
    run: () => handleMessage({ type: "run" }),
    dispose: () => currentPanel?.dispose(),
  };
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
  const generation = ++openGeneration;
  if (args.moldRef) {
    state.mold = args.moldRef;
    if (args.moldRef.kind === "expression") {
      state.inlineMode = true;
      state.inlineScript = args.moldRef.cliArg;
    } else {
      state.inlineMode = false;
    }
    syncMoldSourceTracking();
  }
  if (args.inputUri) {
    await linkInputFile(args.inputUri, generation);
    if (generation !== openGeneration) return;
  }

  if (!currentPanel) {
    currentPanel = vscode.window.createWebviewPanel(
      "fimod.playground",
      "Playground",
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: args.preserveFocus ?? true },
      {
        enableScripts: true,
        // Ctrl+F searches the input and output panes.
        enableFindWidget: true,
        localResourceRoots: [vscode.Uri.file(path.join(__dirname))],
      },
    );

    const hljsUri = currentPanel.webview.asWebviewUri(vscode.Uri.file(path.join(__dirname, "hljs.js")));
    const codiconCssUri = currentPanel.webview.asWebviewUri(vscode.Uri.file(path.join(__dirname, "codicon.css")));
    lastRendered = undefined;
    currentPanel.webview.html = buildPlaygroundHtml(
      currentPanel.webview,
      hljsUri,
      codiconCssUri,
      playgroundTestingEnabled,
    );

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
          if (state.live) scheduleRun(0);
        }
      }),
    );
  } else {
    currentPanel.reveal(vscode.ViewColumn.Beside, args.preserveFocus ?? true);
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
  openGeneration++;
  inputLoadGeneration++;
  invalidateExecution();
  disposeMany(disposables);
  disposeInputSourceTracking();
  disposeMoldSourceTracking();
  if (runTimer) {
    clearTimeout(runTimer);
    runTimer = undefined;
  }
}

function invalidateExecution(): number {
  executionGeneration++;
  nonLiveRunController?.abort();
  nonLiveRunController = undefined;
  return executionGeneration;
}

function disposeInputSourceTracking(): void {
  disposeMany(inputSourceDisposables);
}

function disposeMoldSourceTracking(): void {
  disposeMany(moldSourceDisposables);
}

function unlinkInputSource(): void {
  inputLoadGeneration++;
  disposeInputSourceTracking();
  state.inputSource = undefined;
}

function scheduleRun(delayMs: number): void {
  if (runTimer) clearTimeout(runTimer);
  const generation = invalidateExecution();
  runTimer = setTimeout(() => {
    runTimer = undefined;
    void runCurrentMode(generation);
  }, delayMs);
}

function isCurrentExecution(generation: number): boolean {
  return generation === executionGeneration;
}

async function runCurrentMode(generation: number): Promise<void> {
  if (!isCurrentExecution(generation)) return;
  if (state.live) {
    await runLive(generation);
    return;
  }
  await watchRunner.stop();
  if (!isCurrentExecution(generation)) return;
  await runOnce(generation);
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
  await currentPanel.webview.postMessage({ type: "status", text, stale: Boolean(state.lastOutput) });
  return true;
}

/**
 * Text fields left out of a `state` message: ones the webview just sent, or ones
 * that did not change. Posting them would copy the whole text (possibly megabytes) for nothing.
 */
type EchoedField = "inputText" | "inlineScript";

async function postState(...omitted: EchoedField[]): Promise<void> {
  if (!currentPanel) return;
  const message = {
    type: "state",
    mold: state.mold ? { displayName: state.mold.displayName, kind: state.mold.kind } : undefined,
    ...(omitted.includes("inputText") ? {} : { inputText: state.inputText }),
    inputEmpty: !state.inputText,
    inputSourceLabel: state.inputSourceLabel,
    inputIsEdited: state.inputIsEdited,
    inlineMode: state.inlineMode,
    ...(omitted.includes("inlineScript") ? {} : { inlineScript: state.inlineScript }),
    inputFormatOverride: state.inputFormatOverride,
    outputFormatOverride: state.outputFormatOverride,
    moldArgs: state.moldArgs,
    live: state.live,
    debug: state.debug,
    pendingChange: state.pendingChange,
  };
  if (playgroundTestingEnabled) lastStateFields = Object.keys(message);
  await currentPanel.webview.postMessage(message);
}

async function noteContentChanged(kind: PendingChangeKind, echoed?: EchoedField): Promise<void> {
  state.changeGeneration++;
  state.pendingChange = kind;
  if (state.live) invalidateExecution();
  await postState(...(echoed ? [echoed] : []));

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
  if (kind === "options") return "Options changed. Run to refresh.";
  return "Input changed. Run to refresh.";
}

async function clearPendingChangeIfCurrent(generation: number): Promise<void> {
  if (state.changeGeneration !== generation || !state.pendingChange) return;
  state.pendingChange = undefined;
  await postState("inputText", "inlineScript");
}

async function linkInputFile(uri: vscode.Uri, openToken = openGeneration): Promise<boolean> {
  if (uri.scheme !== "file") return false;

  const loadToken = ++inputLoadGeneration;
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
    await refreshLinkedInputSource(source, { initial: true, loadToken });
  } catch (e) {
    if (openToken !== openGeneration || loadToken !== inputLoadGeneration || state.inputSource !== source) return false;
    unlinkInputSource();
    state.inputText = "";
    state.inputSourceLabel = undefined;
    void vscode.window.showErrorMessage(`Cannot read input: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }

  if (openToken !== openGeneration || loadToken !== inputLoadGeneration || state.inputSource !== source) return false;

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

async function refreshLinkedInputSource(
  source: LinkedInputSource,
  options: { initial?: boolean; loadToken?: number } = {},
): Promise<void> {
  const loadToken = options.loadToken ?? inputLoadGeneration;
  if (loadToken !== inputLoadGeneration || state.inputSource !== source) return;

  const previousText = state.inputText;
  const previousEdited = state.inputIsEdited;
  const { text, edited } = await readLinkedInputText(source);
  if (loadToken !== inputLoadGeneration || state.inputSource !== source) return;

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
      if (state.inputSource === source) {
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

/**
 * The unsaved editor content of the current local mold, if any.
 *
 * Saved molds run from their real path so that files next to them (templates,
 * companion data) resolve. Only unsaved edits go through a temporary copy.
 */
function currentUnsavedLocalMold(): { sourcePath: string; content: string } | undefined {
  const moldPath = state.mold?.fsPath;
  if (!moldPath) return undefined;
  const doc = findOpenTextDocument(moldPath);
  return doc?.isDirty ? { sourcePath: moldPath, content: doc.getText() } : undefined;
}

function detectedInputFormat(inputText: string): string | undefined {
  return detectFormat(inputText, "", state.inputSource?.fsPath);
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
  // Saving switches the run from the temporary copy back to the real file.
  moldSourceDisposables.push(
    vscode.workspace.onDidSaveTextDocument((doc) => isSameUriFile(doc.uri, moldPath) && onMoldChanged()),
  );
}

function buildWatchFiles(input: string, mold: PlaygroundMoldRef): PlaygroundWatchFiles {
  if (mold.kind === "expression") {
    return { input, inlineScript: { content: mold.cliArg } };
  }
  const localMold = currentUnsavedLocalMold();
  return localMold ? { input, localMold } : { input };
}

async function runOnce(generation: number): Promise<void> {
  if (!currentPanel || !isCurrentExecution(generation)) return;
  if (await postMissingRunStatus()) {
    return;
  }

  const panel = currentPanel;
  const inputText = state.inputText;
  const mold = state.mold;
  if (!mold) return;
  const changeGeneration = state.changeGeneration;
  const effectiveInputFormat = state.inputFormatOverride ?? detectedInputFormat(inputText);
  const effectiveOutputFormat = state.outputFormatOverride ?? effectiveInputFormat;
  const controller = new AbortController();
  nonLiveRunController = controller;
  const request: PlaygroundRunRequest & { input: string } = {
    debug: state.debug,
    input: inputText,
    inputFormat: effectiveInputFormat,
    outputFormat: effectiveOutputFormat,
    moldArgs: state.moldArgs ? state.moldArgs.split("\n") : undefined,
    signal: controller.signal,
  };
  if (mold.kind === "expression") {
    request.expression = mold.cliArg;
  } else {
    request.mold = mold.cliArg;
  }

  await panel.webview.postMessage({ type: "running" });
  if (!isCurrentExecution(generation) || currentPanel !== panel) {
    controller.abort();
    return;
  }

  const t0 = Date.now();
  const result = await runPlayground(request, currentUnsavedLocalMold());
  const elapsed = Date.now() - t0;
  if (nonLiveRunController === controller) nonLiveRunController = undefined;
  if (!isCurrentExecution(generation) || currentPanel !== panel || controller.signal.aborted) return;

  if (result.kind === "error") {
    await panel.webview.postMessage({
      type: "error",
      message: result.errorText,
      summary: result.errorSummary,
      details: result.errorDetails,
      lastOutput: state.lastOutput,
      elapsed,
    });
  } else {
    state.lastOutput = { text: result.output, format: effectiveOutputFormat };
    await panel.webview.postMessage({
      type: "result",
      output: result.output,
      format: effectiveOutputFormat,
      elapsed,
      messages: result.messages,
    });
  }
  await clearPendingChangeIfCurrent(changeGeneration);
}

async function runLive(generation: number): Promise<void> {
  if (!currentPanel || !isCurrentExecution(generation)) return;
  if (await postMissingRunStatus()) {
    await watchRunner.stop();
    return;
  }

  const mold = state.mold;
  if (!mold) return;

  const inputText = state.inputText;
  const runGeneration = state.changeGeneration;
  const effectiveInputFormat = state.inputFormatOverride ?? detectedInputFormat(inputText);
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
      if (currentPanel && isCurrentExecution(generation)) {
        await currentPanel.webview.postMessage({ type: "running" });
      }
    },
    onResult: async (output, elapsed, messages) => {
      if (!currentPanel || !isCurrentExecution(generation)) return;
      state.lastOutput = { text: output, format: effectiveOutputFormat };
      await currentPanel.webview.postMessage({
        type: "result",
        output,
        format: effectiveOutputFormat,
        elapsed,
        messages: messages ?? [],
      });
      await clearPendingChangeIfCurrent(runGeneration);
    },
    onError: async (message, elapsed) => {
      if (!currentPanel || !isCurrentExecution(generation)) return;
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
  const meaningful = lines.filter((line) => !/^\[watch]\s+run #\d+ failed\b/.test(line));
  const summary = stderrCause(meaningful.join("\n")) ?? lines[0] ?? "Fimod returned an error.";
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

async function applyOptionsChange(): Promise<void> {
  if (state.live) {
    scheduleRun(DEBOUNCE_MS);
    return;
  }
  await noteContentChanged("options");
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
    await postState("inlineScript");
    return;
  }
  if (currentPanel) currentPanel.title = buildTitle();
  await noteContentChanged("script", "inlineScript");
}

async function pickMold(): Promise<void> {
  const c = await pickMoldOrExpression(await getWorkspaceMolds(), {
    includeInlineScript: true,
    inlineScriptActive: state.inlineMode,
    placeholder: "Select a transform source, or type a Python expression",
    title: "Fimod Playground",
  });
  if (!c) return;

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

/** Open the last output in an untitled editor, for search, folding and selection. */
async function openOutputInEditor(): Promise<void> {
  const output = state.lastOutput ? { ...state.lastOutput } : undefined;
  if (!output) return;
  const language = languageForFormat(output.format, await vscode.languages.getLanguages());
  const doc = await vscode.workspace.openTextDocument({ content: output.text, language });
  await vscode.window.showTextDocument(doc, { viewColumn: currentPanel?.viewColumn, preview: false });
}

async function copyOutput(): Promise<void> {
  if (!state.lastOutput) return;
  await vscode.env.clipboard.writeText(state.lastOutput.text);
  void vscode.window.showInformationMessage("Output copied to clipboard.");
}

async function saveOutput(): Promise<void> {
  const output = state.lastOutput ? { ...state.lastOutput } : undefined;
  if (!output) return;
  const ext = fileExtensionForFormat(output.format);
  const defaultUri = vscode.workspace.workspaceFolders?.[0]
    ? vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, `playground-output.${ext}`)
    : undefined;
  const target = await vscode.window.showSaveDialog({ defaultUri, saveLabel: "Save Playground output" });
  if (!target) return;
  await vscode.workspace.fs.writeFile(target, Buffer.from(output.text, "utf-8"));
  void vscode.window.showInformationMessage(`Saved → ${path.basename(target.fsPath)}`);
}

type InboundMessage =
  | {
      type:
        | "pickMold"
        | "pickInput"
        | "pasteInput"
        | "clearInput"
        | "openOutput"
        | "copyOutput"
        | "saveOutput"
        | "run"
        | "refresh";
    }
  | { type: "editInput" | "setInputFormat" | "setOutputFormat" | "setArgs" | "setInlineScript"; value: string }
  | { type: "toggleLive" | "toggleDebug"; value: boolean }
  | { type: "testRendered"; rendered: PlaygroundRenderedSnapshot };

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
      await noteContentChanged("input", "inputText");
      break;
    case "openOutput":
      await openOutputInEditor();
      break;
    case "copyOutput":
      await copyOutput();
      break;
    case "saveOutput":
      await saveOutput();
      break;
    case "setInputFormat":
      state.inputFormatOverride = msg.value || undefined;
      await applyOptionsChange();
      break;
    case "setOutputFormat":
      state.outputFormatOverride = msg.value || undefined;
      await applyOptionsChange();
      break;
    case "setArgs":
      state.moldArgs = msg.value ?? "";
      await applyOptionsChange();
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
      await applyOptionsChange();
      break;
    case "run":
      scheduleRun(0);
      break;
    case "testRendered":
      if (playgroundTestingEnabled) lastRendered = msg.rendered;
      break;
    case "refresh":
      invalidateRegistryCache();
      invalidateMoldCache();
      scheduleRun(0);
      break;
  }
}
