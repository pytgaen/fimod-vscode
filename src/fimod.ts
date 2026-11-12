import * as vscode from "vscode";
import * as fs from "node:fs";
import * as path from "node:path";
import { execFile, type ExecFileException } from "node:child_process";
import {
  createTTLCache,
  getBinaryName,
  isVersionAtLeast,
  MIN_FIMOD_VERSION,
  parseFimodVersion,
  safeJsonParse,
} from "./util.js";

let extensionContext: vscode.ExtensionContext | undefined;

export function setExtensionContext(ctx: vscode.ExtensionContext): void {
  extensionContext = ctx;
}

export interface FimodMessage {
  level: "info" | "warn" | "error" | "fail" | "print";
  text: string;
}

export interface FimodResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  messages: FimodMessage[];
  cancelled?: boolean;
  processError?: string;
}

export interface FimodRunOptions {
  signal?: AbortSignal;
}

let outputChannel: vscode.OutputChannel | undefined;

export function initOutputChannel(ctx: vscode.ExtensionContext): vscode.OutputChannel {
  outputChannel = vscode.window.createOutputChannel("Fimod");
  ctx.subscriptions.push(outputChannel);
  return outputChannel;
}

export function getOutputChannel(): vscode.OutputChannel {
  if (!outputChannel) {
    outputChannel = vscode.window.createOutputChannel("Fimod");
  }
  return outputChannel;
}

export function getFimodBinaryPath(): string {
  const configured = vscode.workspace.getConfiguration("fimod").get<string>("binaryPath");
  if (configured) {
    return configured;
  }
  if (extensionContext) {
    const managed = path.join(extensionContext.globalStorageUri.fsPath, "bin", getBinaryName());
    if (fs.existsSync(managed)) {
      return managed;
    }
  }
  return "fimod";
}

const MSG_RE = /^\[(info|warn|error|FAIL)]\s*(.*)$/;

export function parseStderr(stderr: string): FimodMessage[] {
  if (!stderr.trim()) {
    return [];
  }
  return stderr
    .trim()
    .split("\n")
    .map((line) => {
      const m = line.match(MSG_RE);
      if (m) {
        return { level: m[1].toLowerCase() as FimodMessage["level"], text: m[2] };
      }
      return { level: "print" as const, text: line };
    });
}

interface VersionGuardCache {
  bin: string;
  result?: FimodResult;
}

let versionGuardCache: VersionGuardCache | undefined;

export function invalidateFimodVersionGuard(): void {
  versionGuardCache = undefined;
}

function isVersionCommand(args: string[]): boolean {
  return args.length === 1 && args[0] === "--version";
}

function versionGuardError(rawVersion: string | null): FimodResult {
  const found = rawVersion ? `found ${rawVersion}` : "could not read the installed version";
  const text = `fimod ${MIN_FIMOD_VERSION} or newer is required (${found}). Update fimod to continue.`;
  return {
    stdout: "",
    stderr: `[error] ${text}\n`,
    exitCode: 126,
    messages: [{ level: "error", text }],
  };
}

function cancelledFimodResult(stdout = "", stderr = ""): FimodResult {
  return { stdout, stderr, exitCode: 130, messages: parseStderr(stderr), cancelled: true };
}

async function checkMinimumVersion(bin: string, signal?: AbortSignal): Promise<FimodResult | undefined> {
  if (signal?.aborted) return cancelledFimodResult();
  if (versionGuardCache?.bin === bin) {
    return versionGuardCache.result;
  }

  const versionResult = await execFimod(["--version"], undefined, { signal, skipVersionGuard: true });
  if (versionResult.cancelled) return versionResult;
  if (versionResult.exitCode !== 0) {
    versionGuardCache = { bin, result: versionResult };
    return versionResult;
  }

  const version = parseFimodVersion(versionResult.stdout);
  if (!version || !isVersionAtLeast(version, MIN_FIMOD_VERSION)) {
    const result = versionGuardError(version);
    versionGuardCache = { bin, result };
    return result;
  }

  versionGuardCache = { bin };
  return undefined;
}

async function execFimod(
  args: string[],
  stdin?: string,
  options: FimodRunOptions & { skipVersionGuard?: boolean } = {},
): Promise<FimodResult> {
  if (options.signal?.aborted) return cancelledFimodResult();
  const bin = getFimodBinaryPath();
  if (!options.skipVersionGuard && !isVersionCommand(args)) {
    const guardError = await checkMinimumVersion(bin, options.signal);
    if (guardError) {
      return guardError;
    }
  }
  if (options.signal?.aborted) return cancelledFimodResult();

  const ch = getOutputChannel();
  ch.appendLine(`> ${bin} ${args.join(" ")}`);
  if (stdin !== undefined) {
    ch.appendLine(`  stdin: ${stdin.length} chars`);
  }
  return new Promise((resolve) => {
    const proc = execFile(
      bin,
      args,
      { maxBuffer: 24 * 1024 * 1024, signal: options.signal },
      (error, stdout, stderr) => {
        const cancelled = Boolean(options.signal?.aborted || error?.name === "AbortError");
        const exitCode = cancelled
          ? 130
          : error
            ? typeof (error as ExecFileException).code === "number"
              ? ((error as ExecFileException).code as number)
              : 1
            : 0;
        ch.appendLine(`  exit: ${exitCode}${cancelled ? " (cancelled)" : ""} | stdout: ${stdout?.length ?? 0} chars`);
        const processError = !cancelled && error && typeof error.code !== "number" ? error.message : undefined;
        if (processError) ch.appendLine(`  process error: ${processError}`);
        resolve({
          stdout: stdout ?? "",
          stderr: stderr ?? "",
          exitCode,
          messages: parseStderr(stderr ?? ""),
          ...(cancelled ? { cancelled: true } : {}),
          ...(processError ? { processError } : {}),
        });
      },
    );
    if (stdin !== undefined && proc.stdin) {
      proc.stdin.on("error", (error: NodeJS.ErrnoException) => {
        if (!options.signal?.aborted) ch.appendLine(`  stdin error: ${error.message}`);
      });
      proc.stdin.write(stdin);
      proc.stdin.end();
    }
  });
}

export async function runFimod(args: string[], stdin?: string, options: FimodRunOptions = {}): Promise<FimodResult> {
  return await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: "Fimod" }, () =>
    execFimod(args, stdin, options),
  );
}

/** Run without progress indicator (for internal/background calls like --version, mold list). */
export function runFimodQuiet(args: string[], stdin?: string, options: FimodRunOptions = {}): Promise<FimodResult> {
  return execFimod(args, stdin, options);
}

export async function getVersion(): Promise<string | null> {
  const result = await runFimodQuiet(["--version"]);
  if (result.exitCode !== 0) {
    return null;
  }
  // Output: "fimod X.Y.Z standard (Monty engine: vA.B.C)"
  return result.stdout.trim();
}

export function logStderr(result: FimodResult): void {
  const ch = getOutputChannel();
  for (const msg of result.messages) {
    const prefix = msg.level === "print" ? "" : `[${msg.level}] `;
    ch.appendLine(`${prefix}${msg.text}`);
  }
}

const DIAGNOSTIC_PREFIX_RE = /^\[(info|warn|error|FAIL)]\s*/i;
const MAX_ERROR_SUMMARY_LENGTH = 220;

function stripDiagnosticPrefix(line: string): string {
  return line.replace(DIAGNOSTIC_PREFIX_RE, "").trim();
}

function truncateSummary(text: string): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= MAX_ERROR_SUMMARY_LENGTH) {
    return singleLine;
  }
  return `${singleLine.slice(0, MAX_ERROR_SUMMARY_LENGTH - 1)}…`;
}

export function extractErrorSummary(result: FimodResult): string {
  if (result.processError) return truncateSummary(result.processError);
  const tagged = result.messages.filter((m) => m.level === "error" || m.level === "fail").map((m) => m.text);
  if (tagged.length > 0) return truncateSummary(tagged.join(" / "));
  const firstLine = result.stderr.split("\n").find((l) => l.trim());
  if (firstLine) return truncateSummary(stripDiagnosticPrefix(firstLine));
  return `exit ${result.exitCode}`;
}

export function extractErrorDetails(result: FimodResult): string {
  const stderr = result.stderr.trim();
  if (result.processError) return [result.processError, stderr].filter(Boolean).join("\n\n");
  if (stderr) {
    return stderr;
  }

  const messages = result.messages
    .map((msg) => {
      const prefix = msg.level === "print" ? "" : `[${msg.level}] `;
      return `${prefix}${msg.text}`;
    })
    .join("\n")
    .trim();
  return messages || `Exit code ${result.exitCode}`;
}

export function formatFimodErrorMessage(contextMessage: string, result: FimodResult): string {
  const summary = extractErrorSummary(result);
  return `${contextMessage}: ${summary} (exit ${result.exitCode}).`;
}

export function showError(message: string, result?: FimodResult): void {
  if (result) {
    logStderr(result);
  }
  void vscode.window.showErrorMessage(message, "Show Output").then((choice) => {
    if (choice === "Show Output") {
      getOutputChannel().show();
    }
  });
}

export function handleFimodError(result: FimodResult, contextMessage: string): boolean {
  if (result.exitCode !== 0) {
    showError(formatFimodErrorMessage(contextMessage, result), result);
    return true;
  }
  logStderr(result);
  return false;
}

// --- Mold listing with TTL cache ---

export interface MoldItem {
  name: string;
  source?: string;
  description?: string;
}

const moldCache = createTTLCache<MoldItem[]>(30_000);

export function invalidateMoldCache(): void {
  moldCache.invalidate();
}

export async function listMolds(): Promise<MoldItem[]> {
  const cached = moldCache.get();
  if (cached) {
    return cached;
  }

  const result = await runFimodQuiet(["mold", "list", "--output-format", "json"]);
  if (handleFimodError(result, "Failed to list molds")) {
    return [];
  }

  const parsed = safeJsonParse<unknown>(result.stdout, []);
  const items: MoldItem[] = Array.isArray(parsed)
    ? parsed.map((m: any) => ({
        name: typeof m === "string" ? m : (m.name ?? ""),
        source: m.source,
        description: m.description ?? m.doc ?? "",
      }))
    : [];

  moldCache.set(items);
  return items;
}
