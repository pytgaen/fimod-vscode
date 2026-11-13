import * as vscode from "vscode";
import * as path from "node:path";
import * as os from "node:os";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import {
  buildCommandText,
  buildMoldRunPlan,
  createLatestRunGate,
  cssGridTemplateAreas,
  initialClayValues,
  interpolate,
  parseClaymation,
  parseLayoutMatrix,
  type ClayCommandSpec,
  type ClaymationSpec,
  type ClayValueMap,
  type ClayVariable,
} from "./claymation.js";
import { buildShapeArgs, type ShapeArgsInput } from "./fimodArgs.js";
import { extractErrorDetails, extractErrorSummary, getOutputChannel, logStderr, runFimod } from "./fimod.js";
import { materializeInlineScript } from "./playgroundInline.js";
import { escapeHtml, getNonce } from "./util.js";
import { readUtf8FileBounded } from "./claymationPreview.js";

interface ClaymationRuntimeState {
  uri: vscode.Uri;
  /** Definition text the spec was parsed from, to skip reloads that change nothing. */
  sourceText: string;
  spec: ClaymationSpec;
  values: ClayValueMap;
  commandVarOptions: Record<string, string[]>;
}

interface ClaymationLoadBlocker {
  uri: string;
  markReached(): void;
  released: Promise<void>;
}

export interface ClaymationLoadBlock {
  reached: Promise<void>;
  release(): void;
}

interface ShellResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

interface ClaymationRun {
  generation: number;
  panel: vscode.WebviewPanel;
  state: ClaymationRuntimeState;
  abortController: AbortController;
}

export type ClaymationHostMessage =
  | { type: "generation"; generation: number }
  | { type: "state"; generation?: number; title: string; varsHtml: string }
  | { type: "pane"; generation?: number; source: string; text: string }
  | { type: "status"; generation: number; status: string }
  | { type: "testClickRefreshCommandVar"; name: string };

export type ClaymationRenderedMessage =
  | { type: "pane"; generation?: number; source: string; text: string }
  | { type: "status"; generation: number; status: string };

export interface ClaymationTestingApi {
  onDidPostMessage: vscode.Event<ClaymationHostMessage>;
  onDidRenderMessage: vscode.Event<ClaymationRenderedMessage>;
  approveMold(uri: vscode.Uri, target: string): void;
  approveShell(uri: vscode.Uri, command: string): void;
  blockNextLoad(uri: vscode.Uri): ClaymationLoadBlock;
  clickRefreshCommandVariable(name: string): Thenable<boolean>;
  reload(): Promise<void>;
  dispose(): void;
}

type WebviewMessage =
  | { type: "ready" }
  | { type: "run" }
  | { type: "reload" }
  | { type: "varChanged"; name: string; value: string }
  | { type: "pickFile"; name: string }
  | { type: "refreshCommandVar"; name: string }
  | { type: "testRendered"; message: ClaymationRenderedMessage };

let currentPanel: vscode.WebviewPanel | undefined;
let runtime: ClaymationRuntimeState | undefined;
let definitionValid = false;
let clayWatcher: vscode.FileSystemWatcher | undefined;
/** Watchers of the files a definition reads, by path, for the definition `dataWatchersUri`. */
let dataWatchers = new Map<string, vscode.FileSystemWatcher>();
let dataWatchersUri: string | undefined;
let runTimer: NodeJS.Timeout | undefined;
let activeRunController: AbortController | undefined;
let nextLoadBlocker: ClaymationLoadBlocker | undefined;
let pendingOpenRequestGeneration: number | undefined;
const runGate = createLatestRunGate();
const openRequestGate = createLatestRunGate();
const pickerRequestGate = createLatestRunGate();
const approvedShellCommands = new Set<string>();
const approvedMoldRuns = new Set<string>();
const claymationMessageEmitter = new vscode.EventEmitter<ClaymationHostMessage>();
const claymationRenderedMessageEmitter = new vscode.EventEmitter<ClaymationRenderedMessage>();
let claymationTestingEnabled = false;

const DEFAULT_DEBOUNCE_MS = 200;
const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
const MAX_COMMAND_OUTPUT_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_PREVIEW_BYTES = 1024 * 1024;
const MIN_MAX_PREVIEW_BYTES = 1024;
const MAX_MAX_PREVIEW_BYTES = 64 * 1024 * 1024;

export function createClaymationTestingApi(): ClaymationTestingApi {
  claymationTestingEnabled = true;
  return {
    onDidPostMessage: claymationMessageEmitter.event,
    onDidRenderMessage: claymationRenderedMessageEmitter.event,
    approveMold: (uri, target) => approvedMoldRuns.add(`${uri.fsPath}\0mold\0${target}`),
    approveShell: (uri, command) => approvedShellCommands.add(`${uri.fsPath}\0${command}`),
    blockNextLoad: createLoadBlock,
    clickRefreshCommandVariable: (name) =>
      currentPanel
        ? sendWebviewMessage(currentPanel, { type: "testClickRefreshCommandVar", name })
        : Promise.resolve(false),
    reload: () => reloadClaymation(),
    dispose: () => disposeClaymation(),
  };
}

export function disposeClaymation(): void {
  openRequestGate.begin();
  pendingOpenRequestGeneration = undefined;
  invalidateRuns();
  const panel = currentPanel;
  currentPanel = undefined;
  runtime = undefined;
  definitionValid = false;
  disposeClayWatcher();
  disposeDataWatchers();
  panel?.dispose();
}

function createLoadBlock(uri: vscode.Uri): ClaymationLoadBlock {
  if (nextLoadBlocker) throw new Error("A Claymation load is already blocked");
  let markReached!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => {
    markReached = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const blocker = { uri: uri.toString(), markReached, released };
  nextLoadBlocker = blocker;
  return {
    reached,
    release: () => {
      if (nextLoadBlocker === blocker) nextLoadBlocker = undefined;
      release();
    },
  };
}

export async function openClaymation(arg?: vscode.Uri): Promise<void> {
  const requestGeneration = openRequestGate.begin();
  pendingOpenRequestGeneration = undefined;
  const uri = await resolveClaymationUri(arg);
  if (!uri || !openRequestGate.isCurrent(requestGeneration)) return;
  pendingOpenRequestGeneration = requestGeneration;
  invalidateRuns();
  definitionValid = false;
  disposeDataWatchers();
  const previousState = runtime;

  try {
    const nextState = await loadClaymation(uri, previousState);
    if (!isCurrentOpenRequest(requestGeneration)) {
      finishOpenRequest(requestGeneration);
      return;
    }
    runtime = nextState;
    definitionValid = true;
  } catch (err) {
    if (!isCurrentOpenRequest(requestGeneration)) {
      finishOpenRequest(requestGeneration);
      return;
    }
    finishOpenRequest(requestGeneration);
    vscode.window.showErrorMessage(`Could not open Claymation: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  if (!currentPanel) {
    currentPanel = vscode.window.createWebviewPanel(
      "fimod.claymation",
      "Claymation",
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, localResourceRoots: [] },
    );
    currentPanel.webview.onDidReceiveMessage((msg: WebviewMessage) => void handleMessage(msg));
    currentPanel.onDidDispose(() => {
      disposeClaymation();
    });
  } else {
    currentPanel.reveal(vscode.ViewColumn.Beside, true);
  }

  renderPanel();
  await postState();
  if (!isCurrentOpenRequest(requestGeneration)) {
    finishOpenRequest(requestGeneration);
    return;
  }
  scheduleRun(0);
  syncClayWatcher(uri);
  finishOpenRequest(requestGeneration);
}

function isCurrentOpenRequest(requestGeneration: number): boolean {
  return openRequestGate.isCurrent(requestGeneration);
}

function finishOpenRequest(requestGeneration: number): void {
  if (pendingOpenRequestGeneration === requestGeneration) pendingOpenRequestGeneration = undefined;
}

async function resolveClaymationUri(arg?: vscode.Uri): Promise<vscode.Uri | undefined> {
  if (arg instanceof vscode.Uri && arg.scheme === "file") return arg;
  const activeUri = vscode.window.activeTextEditor?.document.uri;
  if (activeUri?.scheme === "file" && activeUri.fsPath.endsWith(".toml")) return activeUri;
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    openLabel: "Open Claymation",
    filters: { Claymation: ["toml"], All: ["*"] },
  });
  return picked?.[0];
}

async function loadClaymation(
  uri: vscode.Uri,
  previousState: ClaymationRuntimeState | undefined,
): Promise<ClaymationRuntimeState> {
  const blocker = nextLoadBlocker;
  if (blocker?.uri === uri.toString()) {
    nextLoadBlocker = undefined;
    blocker.markReached();
    await blocker.released;
  }
  const text = await readFile(uri.fsPath, "utf-8");
  const spec = parseClaymation(text);
  const defaults = initialClayValues(spec);
  const previousValues =
    previousState?.uri.toString() === uri.toString() ? previousState.values : (Object.create(null) as ClayValueMap);
  const values = cloneValues(defaults);
  for (const name of Object.keys(values)) {
    if (previousValues[name] !== undefined) values[name] = previousValues[name];
  }
  return {
    uri,
    sourceText: text,
    spec,
    values,
    commandVarOptions: Object.create(null) as Record<string, string[]>,
  };
}

function cloneValues(values: ClayValueMap): ClayValueMap {
  const copy = Object.create(null) as ClayValueMap;
  for (const [name, value] of Object.entries(values)) copy[name] = value;
  return copy;
}

function cloneCommandOptions(options: Record<string, string[]>): Record<string, string[]> {
  const copy = Object.create(null) as Record<string, string[]>;
  for (const [name, values] of Object.entries(options)) copy[name] = [...values];
  return copy;
}

function renderPanel(): void {
  if (!currentPanel || !runtime) return;
  currentPanel.title = panelTitle();
  currentPanel.webview.html = buildHtml(
    runtime.spec,
    renderVarsHtml(runtime.spec, runtime.values, runtime.commandVarOptions),
  );
}

async function handleMessage(msg: WebviewMessage): Promise<void> {
  if (!runtime) return;
  switch (msg.type) {
    case "ready":
      await postState();
      break;
    case "run":
      scheduleRun(0, true);
      break;
    case "reload":
      await reloadClaymation();
      break;
    case "varChanged":
      if (runtime.spec.vars[msg.name]) {
        runtime.values[msg.name] = msg.value;
        scheduleRun(variableDebounce(runtime.spec.vars[msg.name]));
      }
      break;
    case "pickFile":
      await pickVariableFile(msg.name);
      break;
    case "refreshCommandVar":
      refreshCommandVariableAndRun(msg.name);
      break;
    case "testRendered":
      if (claymationTestingEnabled) claymationRenderedMessageEmitter.fire(msg.message);
      break;
  }
}

function variableDebounce(variable: ClayVariable): number {
  return variable.debounce_ms ?? DEFAULT_DEBOUNCE_MS;
}

async function reloadClaymation(): Promise<void> {
  if (!runtime || pendingOpenRequestGeneration !== undefined) return;
  const uri = runtime.uri;
  const previousState = runtime;
  // A save without changes, or a late event for the write that preceded opening,
  // must not restart the panel: that would discard the run in progress.
  const text = await readFile(uri.fsPath, "utf-8").catch(() => undefined);
  if (runtime !== previousState || pendingOpenRequestGeneration !== undefined) return;
  if (definitionValid && text !== undefined && text === previousState.sourceText) return;
  const generation = invalidateRuns();
  definitionValid = false;
  try {
    const nextState = await loadClaymation(uri, previousState);
    if (pendingOpenRequestGeneration !== undefined || !runGate.isCurrent(generation)) return;
    runtime = nextState;
    definitionValid = true;
    renderPanel();
    await postState();
    if (!runGate.isCurrent(generation)) return;
    scheduleRun(0);
  } catch (err) {
    if (!runGate.isCurrent(generation)) return;
    definitionValid = false;
    const message = err instanceof Error ? err.message : String(err);
    postPane("stderr", message);
    postStatus(generation, `error: ${message}`);
    getOutputChannel().appendLine(`[Claymation reload] ${message}`);
  }
}

function scheduleRun(delayMs = DEFAULT_DEBOUNCE_MS, forceCommand = false): void {
  if (!definitionValid) return;
  if (runTimer) clearTimeout(runTimer);
  const generation = beginRunGeneration();
  announceGeneration(generation);
  runTimer = setTimeout(() => {
    runTimer = undefined;
    void runClaymation(generation, forceCommand);
  }, delayMs);
}

function invalidateRuns(): number {
  const generation = beginRunGeneration();
  pickerRequestGate.begin();
  announceGeneration(generation);
  if (runTimer) clearTimeout(runTimer);
  runTimer = undefined;
  return generation;
}

function beginRunGeneration(): number {
  activeRunController?.abort();
  activeRunController = undefined;
  return runGate.begin();
}

function createRun(generation: number): ClaymationRun | undefined {
  if (!definitionValid || !runGate.isCurrent(generation) || !currentPanel || !runtime) return undefined;
  const abortController = new AbortController();
  activeRunController = abortController;
  return {
    generation,
    panel: currentPanel,
    abortController,
    state: {
      uri: runtime.uri,
      sourceText: runtime.sourceText,
      spec: runtime.spec,
      values: cloneValues(runtime.values),
      commandVarOptions: cloneCommandOptions(runtime.commandVarOptions),
    },
  };
}

function finishRun(run: ClaymationRun): void {
  if (activeRunController === run.abortController) activeRunController = undefined;
}

function isCurrentRun(run: ClaymationRun): boolean {
  return (
    runGate.isCurrent(run.generation) &&
    currentPanel === run.panel &&
    runtime?.uri.toString() === run.state.uri.toString()
  );
}

function applyRunState(run: ClaymationRun): boolean {
  if (!isCurrentRun(run) || !runtime) return false;
  runtime.values = cloneValues(run.state.values);
  runtime.commandVarOptions = cloneCommandOptions(run.state.commandVarOptions);
  return true;
}

async function runClaymation(generation: number, forceCommand: boolean): Promise<void> {
  const run = createRun(generation);
  if (!run) return;
  try {
    // Watch before reading, so a change made during or right after the run is seen.
    syncDataWatchers(run.state);
    postStatusForRun(run, "running");
    await refreshAllCommandVariables(run);
    if (!isCurrentRun(run)) return;
    await updatePreviewPanes(run);
    if (!isCurrentRun(run)) return;
    await runMoldPane(run);
    if (!isCurrentRun(run)) return;
    await runCommandPane(run, forceCommand);
    if (!isCurrentRun(run)) return;
    syncDataWatchers(run.state);
    postStatusForRun(run, "idle");
  } catch (err) {
    if (isCurrentRun(run)) {
      const message = err instanceof Error ? err.message : String(err);
      postPaneForRun(run, "stderr", message);
      postStatusForRun(run, `error: ${message}`);
    }
  } finally {
    finishRun(run);
  }
}

async function refreshAllCommandVariables(run: ClaymationRun): Promise<void> {
  let changed = false;
  for (const [name, variable] of Object.entries(run.state.spec.vars)) {
    if (!isCurrentRun(run)) return;
    if (variable.type !== "command" || !variable.command) continue;
    changed = (await refreshCommandVariableForRun(run, name)) || changed;
  }
  if (changed && applyRunState(run)) await postStateForRun(run);
}

function refreshCommandVariableAndRun(name: string): void {
  const variable = runtime?.spec.vars[name];
  if (!variable || variable.type !== "command" || !variable.command) return;
  scheduleRun(0);
}

async function refreshCommandVariableForRun(run: ClaymationRun, name: string): Promise<boolean> {
  const variable = run.state.spec.vars[name];
  if (!variable || variable.type !== "command" || !variable.command) return false;
  const command = interpolate(variable.command, run.state.values);
  const result = await runShellCommand(
    command,
    undefined,
    run.state,
    () => isCurrentRun(run),
    run.abortController.signal,
  );
  if (!isCurrentRun(run)) return false;
  if (result.exitCode !== 0) {
    const detail = result.stderr.trim();
    throw new Error(detail || `Command variable "${name}" failed with exit code ${result.exitCode}.`);
  }
  if (result.stderr.trim()) postPaneForRun(run, "stderr", result.stderr);
  const options = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  run.state.commandVarOptions[name] = options;
  if (!options.includes(run.state.values[name])) {
    run.state.values[name] = options[0] ?? "";
  }
  return true;
}

async function updatePreviewPanes(run: ClaymationRun): Promise<void> {
  const maxPreviewBytes = configuredMaxPreviewBytes();
  const sourceCounts = new Map<string, number>();
  for (const pane of Object.values(run.state.spec.layout.panes)) {
    if (pane.source.startsWith("preview:")) {
      sourceCounts.set(pane.source, (sourceCounts.get(pane.source) ?? 0) + 1);
    }
  }
  let displayedPreviewBytes = 0;
  for (const [source, paneCount] of sourceCounts) {
    if (!isCurrentRun(run)) return;
    if (source.startsWith("preview:command:")) {
      await postPaneForRun(run, source, "preview:command is not supported in the VS Code MVP yet.");
      continue;
    }
    const target = interpolate(source.slice("preview:".length), run.state.values).trim();
    if (!target) {
      await postPaneForRun(run, source, "No preview target selected.");
      continue;
    }
    try {
      const filePath = resolveWorkspacePath(target, run.state);
      const content = await readUtf8FileBounded(filePath, maxPreviewBytes);
      const renderedBytes = Buffer.byteLength(content) * paneCount;
      if (displayedPreviewBytes + renderedBytes > maxPreviewBytes) {
        await postPaneForRun(
          run,
          source,
          `Preview not loaded: displaying ${displayPath(filePath, run.state)} would exceed the total Claymation ` +
            `preview budget of ${maxPreviewBytes} bytes configured by fimod.claymation.maxPreviewBytes.`,
        );
        continue;
      }
      displayedPreviewBytes += renderedBytes;
      await postPaneForRun(run, source, content);
    } catch (err) {
      await postPaneForRun(run, source, err instanceof Error ? err.message : String(err));
    }
  }
}

function configuredMaxPreviewBytes(): number {
  const configured = vscode.workspace
    .getConfiguration("fimod.claymation")
    .get<number>("maxPreviewBytes", DEFAULT_MAX_PREVIEW_BYTES);
  if (!Number.isFinite(configured)) return DEFAULT_MAX_PREVIEW_BYTES;
  return Math.min(MAX_MAX_PREVIEW_BYTES, Math.max(MIN_MAX_PREVIEW_BYTES, Math.floor(configured)));
}

async function runMoldPane(run: ClaymationRun): Promise<void> {
  if (!run.state.spec.mold) return;
  const plan = buildMoldRunPlan(run.state.spec, run.state.values);
  if (!plan) return;
  if (!(await ensureMoldExecutionAllowed(run, plan)) || !isCurrentRun(run)) return;
  const { inlineScript, ...shapeInput } = plan;
  const request: ShapeArgsInput = { ...shapeInput };
  if (request.inputPath) request.inputPath = resolveWorkspacePath(request.inputPath, run.state);
  if (request.mold) request.mold = resolveMoldArg(request.mold, run.state);

  let tmpDir: string | undefined;
  try {
    if (inlineScript) {
      tmpDir = await mkdtemp(path.join(os.tmpdir(), "fimod-claymation-"));
      if (!isCurrentRun(run)) return;
      const tmpMold = path.join(tmpDir, "inline.py");
      await writeFile(tmpMold, materializeInlineScript(inlineScript), "utf-8");
      if (!isCurrentRun(run)) return;
      request.mold = tmpMold;
      request.expression = undefined;
    }
    postPaneForRun(run, "mold", "Running fimod…");
    const result = await runFimod(buildShapeArgs(request), undefined, { signal: run.abortController.signal });
    if (!isCurrentRun(run)) return;
    logStderr(result);
    postPaneForRun(run, "stderr", result.stderr.trim());
    if (result.exitCode === 0) {
      postPaneForRun(run, "mold", result.stdout);
    } else {
      postPaneForRun(run, "mold", `${extractErrorSummary(result)}\n\n${extractErrorDetails(result)}`);
    }
  } finally {
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
  }
}

async function ensureMoldExecutionAllowed(
  run: ClaymationRun,
  plan: ReturnType<typeof buildMoldRunPlan>,
): Promise<boolean> {
  if (!plan || !isCurrentRun(run)) return false;
  if (!vscode.workspace.isTrusted) {
    postPaneForRun(run, "mold", "Workspace must be trusted before Claymation molds can run automatically.");
    return false;
  }
  const target =
    plan.mold ??
    (plan.inlineScript ? "inline mold script" : plan.expression ? `expression: ${plan.expression}` : "fimod shape");
  const approvalKey = `${run.state.uri.fsPath}\0mold\0${target}`;
  if (approvedMoldRuns.has(approvalKey)) return true;
  getOutputChannel().appendLine(`[Claymation mold approval] ${target}`);
  const choice = await vscode.window.showWarningMessage(
    `Run fimod mold from Claymation?\n\n${target}`,
    { modal: true },
    "Run",
  );
  if (!isCurrentRun(run)) return false;
  if (choice !== "Run") {
    postPaneForRun(run, "mold", "Mold execution cancelled.");
    return false;
  }
  approvedMoldRuns.add(approvalKey);
  return true;
}

async function runCommandPane(run: ClaymationRun, force: boolean): Promise<void> {
  if (!run.state.spec.command) return;
  const commandSpec = run.state.spec.command;
  if (commandSpec.run === "manual" && !force) {
    postPaneForRun(run, "command", "Manual command. Press Run to execute.");
    return;
  }
  const command = buildCommandText(commandSpec, run.state.values);
  if (!command) {
    postPaneForRun(run, "command", "No command template configured.");
    return;
  }
  postPaneForRun(run, "command", `Running: ${command}`);
  const result = await runShellCommand(
    command,
    commandSpec,
    run.state,
    () => isCurrentRun(run),
    run.abortController.signal,
  );
  if (!isCurrentRun(run)) return;
  postPaneForRun(run, "command", result.stdout || `(exit ${result.exitCode})`);
  postPaneForRun(run, "stderr", result.stderr.trim());
}

function resolveMoldArg(mold: string, state: ClaymationRuntimeState | undefined = runtime): string {
  if (mold.startsWith("@")) return mold;
  if (/^(\.{1,2}[\\/]|[\\/]|~[\\/])/.test(mold) || /\.py$/i.test(mold)) return resolveWorkspacePath(mold, state);
  return mold;
}

function workspaceFolder(state: ClaymationRuntimeState | undefined = runtime): vscode.WorkspaceFolder | undefined {
  if (!state) return vscode.workspace.workspaceFolders?.[0];
  return vscode.workspace.getWorkspaceFolder(state.uri) ?? vscode.workspace.workspaceFolders?.[0];
}

function resolveWorkspacePath(value: string, state: ClaymationRuntimeState | undefined = runtime): string {
  if (!state) return value;
  if (value.startsWith("~/")) return path.join(os.homedir(), value.slice(2));
  if (path.isAbsolute(value)) return value;
  return path.resolve(workspaceFolder(state)?.uri.fsPath ?? path.dirname(state.uri.fsPath), value);
}

function shellCwd(state: ClaymationRuntimeState | undefined = runtime): string {
  if (!state) return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
  return workspaceFolder(state)?.uri.fsPath ?? path.dirname(state.uri.fsPath);
}

async function runShellCommand(
  command: string,
  spec: ClayCommandSpec | undefined,
  state: ClaymationRuntimeState | undefined = runtime,
  canRun?: () => boolean,
  signal?: AbortSignal,
): Promise<ShellResult> {
  if (signal?.aborted || (canRun && !canRun())) return { stdout: "", stderr: "", exitCode: 130 };
  const allowShell = vscode.workspace.getConfiguration("fimod.claymation").get<boolean>("allowShell", true);
  if (!allowShell) {
    return { stdout: "", stderr: "Shell commands are disabled by fimod.claymation.allowShell.", exitCode: 126 };
  }
  if (!vscode.workspace.isTrusted) {
    return { stdout: "", stderr: "Workspace must be trusted before Claymation shell commands can run.", exitCode: 126 };
  }
  const approvalKey = `${state?.uri.fsPath ?? ""}\0${command}`;
  if (!approvedShellCommands.has(approvalKey)) {
    getOutputChannel().appendLine(`[Claymation shell approval] ${command}`);
    const choice = await vscode.window.showWarningMessage(
      `Run shell command from Claymation?\n\n${command}`,
      { modal: true },
      "Run",
    );
    if (choice !== "Run") return { stdout: "", stderr: "Shell command cancelled.", exitCode: 130 };
    if (signal?.aborted || (canRun && !canRun())) return { stdout: "", stderr: "", exitCode: 130 };
    approvedShellCommands.add(approvalKey);
  }
  if (signal?.aborted || (canRun && !canRun())) return { stdout: "", stderr: "", exitCode: 130 };
  const timeout =
    spec?.timeout_ms ??
    vscode.workspace.getConfiguration("fimod.claymation").get<number>("commandTimeoutMs", DEFAULT_COMMAND_TIMEOUT_MS);
  getOutputChannel().appendLine(`> ${command}`);
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let cancelled = false;
    let timedOut = false;
    let outputExceeded = false;
    let terminationRequested = false;
    let settled = false;
    let forceKillTimer: NodeJS.Timeout | undefined;
    const child = spawn(command, {
      cwd: shellCwd(state),
      shell: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });

    const terminate = () => {
      if (terminationRequested) return;
      terminationRequested = true;
      forceKillTimer = terminateShellProcess(child);
    };
    const onAbort = () => {
      if (cancelled) return;
      cancelled = true;
      terminate();
    };
    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      signal?.removeEventListener("abort", onAbort);
      resolve({ stdout, stderr, exitCode });
    };
    const capture = (stream: "stdout" | "stderr", chunk: string | Buffer) => {
      if (outputExceeded) return;
      const text = String(chunk);
      const bytes = Buffer.byteLength(text);
      const currentBytes = stream === "stdout" ? stdoutBytes : stderrBytes;
      if (currentBytes + bytes > MAX_COMMAND_OUTPUT_BYTES) {
        outputExceeded = true;
        stderr += `${stderr ? "\n" : ""}Command output exceeded ${MAX_COMMAND_OUTPUT_BYTES} bytes.`;
        terminate();
        return;
      }
      if (stream === "stdout") {
        stdout += text;
        stdoutBytes += bytes;
      } else {
        stderr += text;
        stderrBytes += bytes;
      }
    };
    child.stdout?.on("data", (chunk: string | Buffer) => capture("stdout", chunk));
    child.stderr?.on("data", (chunk: string | Buffer) => capture("stderr", chunk));
    child.on("error", (error) => {
      stderr += `${stderr ? "\n" : ""}${error.message}`;
      finish(1);
    });
    child.on("close", (code) => {
      const exitCode = cancelled ? 130 : timedOut ? 124 : outputExceeded ? 1 : (code ?? 1);
      finish(exitCode);
    });
    const timeoutTimer =
      timeout > 0
        ? setTimeout(() => {
            timedOut = true;
            stderr += `${stderr ? "\n" : ""}Command timed out after ${timeout} ms.`;
            terminate();
          }, timeout)
        : undefined;
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

function terminateShellProcess(child: ChildProcess): NodeJS.Timeout | undefined {
  const pid = child.pid;
  if (!pid) return undefined;
  if (process.platform === "win32") {
    execFile("taskkill", ["/pid", String(pid), "/T", "/F"], () => undefined);
    return undefined;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
    return undefined;
  }
  const forceKill = setTimeout(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // The process group has already exited.
    }
  }, 1_000);
  forceKill.unref();
  return forceKill;
}

async function pickVariableFile(name: string): Promise<void> {
  if (!runtime) return;
  const requestGeneration = pickerRequestGate.begin();
  const state = runtime;
  const variable = state.spec.vars[name];
  if (!variable) return;
  const current = state.values[name];
  const defaultUri = current ? vscode.Uri.file(resolveWorkspacePath(current, state)) : undefined;
  const isDir = variable.type === "dir";
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: !isDir,
    canSelectFolders: isDir,
    canSelectMany: false,
    defaultUri,
    openLabel: isDir ? "Select directory" : "Select file",
  });
  const uri = picked?.[0];
  if (!uri || runtime !== state || !pickerRequestGate.isCurrent(requestGeneration)) return;
  state.values[name] = displayPath(uri.fsPath, state);
  scheduleRun(0);
  await postState();
}

function displayPath(fsPath: string, state: ClaymationRuntimeState | undefined = runtime): string {
  const folder = workspaceFolder(state);
  if (folder) {
    const rel = path.relative(folder.uri.fsPath, fsPath);
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return rel.split(path.sep).join("/");
  }
  return fsPath;
}

function disposeClayWatcher(): void {
  clayWatcher?.dispose();
  clayWatcher = undefined;
}

function disposeDataWatchers(): void {
  for (const watcher of dataWatchers.values()) watcher.dispose();
  dataWatchers = new Map();
  dataWatchersUri = undefined;
}

function createSingleFileWatcher(fsPath: string): vscode.FileSystemWatcher {
  return vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(vscode.Uri.file(path.dirname(fsPath)), path.basename(fsPath)),
  );
}

function syncClayWatcher(uri: vscode.Uri): void {
  disposeClayWatcher();
  const watched = uri.toString();
  clayWatcher = createSingleFileWatcher(uri.fsPath);
  clayWatcher.onDidChange(() => {
    if (runtime?.uri.toString() === watched) void reloadClaymation();
  });
  clayWatcher.onDidCreate(() => {
    if (runtime?.uri.toString() === watched) void reloadClaymation();
  });
  clayWatcher.onDidDelete(() => {
    if (runtime?.uri.toString() !== watched) return;
    const generation = invalidateRuns();
    definitionValid = false;
    disposeDataWatchers();
    postPane("stderr", "Claymation file was deleted.");
    postStatus(generation, "error: Claymation file was deleted.");
  });
}

/**
 * Watch the files a definition reads, keeping the watchers whose path is unchanged.
 *
 * A new file watcher takes a moment to become active, and a change in that window
 * is lost. Recreating every watcher after each run left such a window right when
 * the run reported idle, so only added paths get a new watcher.
 */
function syncDataWatchers(state: ClaymationRuntimeState | undefined = runtime): void {
  if (!state) return;
  const watchedState = state.uri.toString();
  if (dataWatchersUri !== watchedState) disposeDataWatchers();
  dataWatchersUri = watchedState;
  const scheduleIfCurrent = () => {
    if (runtime?.uri.toString() === watchedState) scheduleRun(100);
  };
  const paths = new Set(collectWatchedPaths(state));
  for (const [fsPath, watcher] of dataWatchers) {
    if (!paths.has(fsPath)) {
      watcher.dispose();
      dataWatchers.delete(fsPath);
    }
  }
  for (const fsPath of paths) {
    if (dataWatchers.has(fsPath)) continue;
    const watcher = createSingleFileWatcher(fsPath);
    watcher.onDidChange(scheduleIfCurrent);
    watcher.onDidCreate(scheduleIfCurrent);
    watcher.onDidDelete(scheduleIfCurrent);
    dataWatchers.set(fsPath, watcher);
  }
}

function collectWatchedPaths(state: ClaymationRuntimeState): string[] {
  const out = new Set<string>();
  const add = (value: string | undefined) => {
    if (!value) return;
    if (value.startsWith("@")) return;
    out.add(resolveWorkspacePath(value, state));
  };
  if (state.spec.mold?.input) add(interpolate(state.spec.mold.input, state.values));
  if (state.spec.mold?.script) {
    const script = interpolate(state.spec.mold.script, state.values).trim();
    if (isLocalPathLike(script)) add(script);
  }
  for (const [name, variable] of Object.entries(state.spec.vars)) {
    if (variable.type === "filepicker") add(state.values[name]);
  }
  for (const pane of Object.values(state.spec.layout.panes)) {
    if (pane.source.startsWith("preview:") && !pane.source.startsWith("preview:command:")) {
      add(interpolate(pane.source.slice("preview:".length), state.values));
    }
  }
  return [...out];
}

function isLocalPathLike(value: string): boolean {
  return /^(\.{1,2}[\\/]|[\\/]|~[\\/])/.test(value) || /\.py$/i.test(value);
}

async function postState(): Promise<void> {
  if (!currentPanel || !runtime) return;
  currentPanel.title = panelTitle(runtime);
  await sendWebviewMessage(currentPanel, {
    type: "state",
    title: panelTitle(runtime),
    varsHtml: renderVarsHtml(runtime.spec, runtime.values, runtime.commandVarOptions),
  });
}

async function postStateForRun(run: ClaymationRun): Promise<void> {
  if (!isCurrentRun(run)) return;
  run.panel.title = panelTitle(run.state);
  await sendWebviewMessage(run.panel, {
    type: "state",
    generation: run.generation,
    title: panelTitle(run.state),
    varsHtml: renderVarsHtml(run.state.spec, run.state.values, run.state.commandVarOptions),
  });
}

function postPane(source: string, text: string): void {
  if (!currentPanel) return;
  void sendWebviewMessage(currentPanel, { type: "pane", source, text });
}

function postStatus(generation: number, status: string): void {
  if (!currentPanel) return;
  void sendWebviewMessage(currentPanel, { type: "status", generation, status });
}

function announceGeneration(generation: number): void {
  if (!currentPanel) return;
  void sendWebviewMessage(currentPanel, { type: "generation", generation });
}

function postPaneForRun(run: ClaymationRun, source: string, text: string): Thenable<boolean> {
  if (!isCurrentRun(run)) return Promise.resolve(false);
  return sendWebviewMessage(run.panel, { type: "pane", generation: run.generation, source, text });
}

function postStatusForRun(run: ClaymationRun, status: string): void {
  if (!isCurrentRun(run)) return;
  void sendWebviewMessage(run.panel, { type: "status", generation: run.generation, status });
}

function sendWebviewMessage(panel: vscode.WebviewPanel, message: ClaymationHostMessage): Thenable<boolean> {
  try {
    return panel.webview.postMessage(message).then(
      (posted) => {
        if (posted) claymationMessageEmitter.fire(message);
        return posted;
      },
      (err) => {
        getOutputChannel().appendLine(`[Claymation webview] ${err instanceof Error ? err.message : String(err)}`);
        return false;
      },
    );
  } catch (err) {
    getOutputChannel().appendLine(`[Claymation webview] ${err instanceof Error ? err.message : String(err)}`);
    return Promise.resolve(false);
  }
}

function panelTitle(state: ClaymationRuntimeState | undefined = runtime): string {
  if (!state) return "Claymation";
  const rawName = state.spec.meta.name;
  const name = typeof rawName === "string" ? rawName : path.basename(state.uri.fsPath);
  return `Claymation: ${name}`;
}

function renderVarsHtml(spec: ClaymationSpec, values: ClayValueMap, commandOptions: Record<string, string[]>): string {
  const rows = Object.entries(spec.vars).map(([name, variable]) =>
    renderVariable(name, variable, values[name] ?? "", commandOptions[name]),
  );
  return rows.length > 0 ? rows.join("\n") : `<p class="muted">No variables configured.</p>`;
}

function renderVariable(name: string, variable: ClayVariable, value: string, commandOptions?: string[]): string {
  const label = escapeHtml(variable.label ?? name);
  const safeName = escapeHtml(name);
  const safeValue = escapeHtml(value);
  const hint =
    variable.type === "command" ? `<button type="button" data-refresh-var="${safeName}">Refresh</button>` : "";
  if (variable.type === "select" || variable.type === "command") {
    const options = variable.type === "command" ? (commandOptions ?? (value ? [value] : [])) : (variable.options ?? []);
    const optionHtml = options
      .map(
        (option) =>
          `<option value="${escapeHtml(option)}"${option === value ? " selected" : ""}>${escapeHtml(option)}</option>`,
      )
      .join("");
    return `<label class="var-row"><span>${label}</span><div class="var-inline"><select data-var="${safeName}">${optionHtml}</select>${hint}</div></label>`;
  }
  if (variable.type === "toggle") {
    return `<label class="var-row var-check"><span>${label}</span><input type="checkbox" data-var="${safeName}"${value === "true" ? " checked" : ""}></label>`;
  }
  if (variable.type === "filepicker" || variable.type === "dir") {
    return `<label class="var-row"><span>${label}</span><div class="var-inline"><input type="text" data-var="${safeName}" value="${safeValue}" placeholder="${escapeHtml(variable.placeholder ?? variable.glob ?? "")}"><button type="button" data-pick-var="${safeName}">Browse…</button></div></label>`;
  }
  return `<label class="var-row"><span>${label}</span><input type="text" data-var="${safeName}" value="${safeValue}" placeholder="${escapeHtml(variable.placeholder ?? "")}"></label>`;
}

function buildHtml(spec: ClaymationSpec, varsHtml: string): string {
  const nonce = getNonce();
  const matrix = parseLayoutMatrix(spec.layout.grid);
  const areas = cssGridTemplateAreas(matrix);
  const panes = Object.entries(spec.layout.panes)
    .map(([id, pane]) => {
      const title = escapeHtml(pane.title ?? pane.source);
      const source = escapeHtml(pane.source);
      const body =
        pane.source === "vars"
          ? `<div id="vars">${varsHtml}</div>`
          : `<pre data-pane-content data-source="${source}"></pre>`;
      return `<section class="pane" style="grid-area: ${escapeHtml(id)}"><header>${title}</header>${body}</section>`;
    })
    .join("\n");
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <style>
    body { margin: 0; height: 100vh; display: flex; flex-direction: column; color: var(--vscode-editor-foreground); background: var(--vscode-editor-background); font-family: var(--vscode-font-family); }
    .toolbar { display: flex; gap: 8px; align-items: center; padding: 8px; border-bottom: 1px solid var(--vscode-panel-border); }
    .toolbar strong { margin-right: auto; }
    button, input, select { color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); padding: 3px 6px; }
    button { cursor: pointer; }
    .muted, #status { color: var(--vscode-descriptionForeground); }
    .grid { flex: 1; min-height: 0; display: grid; gap: 8px; padding: 8px; grid-template-columns: repeat(${Math.max(matrix.columns, 1)}, minmax(0, 1fr)); grid-template-rows: repeat(${Math.max(matrix.rows.length, 1)}, minmax(120px, 1fr)); grid-template-areas: ${areas || '"v"'}; }
    .pane { min-width: 0; min-height: 0; display: flex; flex-direction: column; border: 1px solid var(--vscode-panel-border); background: var(--vscode-sideBar-background); }
    .pane header { padding: 5px 8px; font-weight: 600; border-bottom: 1px solid var(--vscode-panel-border); color: var(--vscode-sideBarTitle-foreground); }
    pre { flex: 1; min-height: 0; margin: 0; padding: 8px; overflow: auto; white-space: pre-wrap; font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); }
    #vars { overflow: auto; padding: 8px; }
    .var-row { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }
    .var-row span { font-weight: 600; }
    .var-row input[type="text"], .var-row select { width: 100%; box-sizing: border-box; }
    .var-inline { display: flex; gap: 6px; }
    .var-inline input, .var-inline select { flex: 1; min-width: 0; }
    .var-check { flex-direction: row; justify-content: space-between; align-items: center; }
  </style>
</head>
<body>
  <div class="toolbar"><strong>Claymation</strong><button id="run">Run</button><button id="reload">Reload</button><span id="status">idle</span></div>
  <main class="grid">${panes}</main>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const vars = document.getElementById('vars');
    const testing = ${claymationTestingEnabled};
    let latestGeneration = -1;
    function wireVars() {
      document.querySelectorAll('[data-var]').forEach((el) => {
        const send = () => vscode.postMessage({ type: 'varChanged', name: el.dataset.var, value: el.type === 'checkbox' ? String(el.checked) : el.value });
        el.addEventListener(el.tagName === 'INPUT' && el.type === 'text' ? 'input' : 'change', send);
      });
      document.querySelectorAll('[data-pick-var]').forEach((el) => el.addEventListener('click', () => vscode.postMessage({ type: 'pickFile', name: el.dataset.pickVar })));
      document.querySelectorAll('[data-refresh-var]').forEach((el) => el.addEventListener('click', () => vscode.postMessage({ type: 'refreshCommandVar', name: el.dataset.refreshVar })));
    }
    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (Number.isInteger(msg.generation)) {
        if (msg.generation < latestGeneration) return;
        latestGeneration = msg.generation;
      }
      if (msg.type === 'state' && vars && vars.innerHTML !== msg.varsHtml) { vars.innerHTML = msg.varsHtml; wireVars(); }
      if (msg.type === 'testClickRefreshCommandVar' && testing) {
        document.querySelectorAll('[data-refresh-var]').forEach((el) => {
          if (el.dataset.refreshVar === msg.name) el.click();
        });
      }
      if (msg.type === 'pane') {
        let renderedText = '';
        document.querySelectorAll('[data-pane-content]').forEach((el) => {
          if (el.dataset.source === msg.source) {
            el.textContent = msg.text || '';
            renderedText = el.textContent;
          }
        });
        if (testing) vscode.postMessage({ type: 'testRendered', message: { type: 'pane', generation: msg.generation, source: msg.source, text: renderedText } });
      }
      if (msg.type === 'status') {
        document.getElementById('status').textContent = msg.status;
        if (testing) vscode.postMessage({ type: 'testRendered', message: { type: 'status', generation: msg.generation, status: document.getElementById('status').textContent } });
      }
    });
    document.getElementById('run').addEventListener('click', () => vscode.postMessage({ type: 'run' }));
    document.getElementById('reload').addEventListener('click', () => vscode.postMessage({ type: 'reload' }));
    wireVars();
    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
}
