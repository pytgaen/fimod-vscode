import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { buildShapeArgs, type ShapeArgsInput } from "./fimodArgs.js";
import { getFimodBinaryPath, getOutputChannel } from "./fimod.js";
import { materializeInlineScript } from "./playgroundInline.js";
import {
  displayWatchArgs,
  materializedMoldSourceKey,
  stableWatchRequestKey,
  type PlaygroundWatchFiles,
} from "./playgroundWatchPlan.js";

export type { PlaygroundWatchFiles } from "./playgroundWatchPlan.js";

/** stderr lines kept to explain a watch process that stopped. */
const STOPPED_DETAIL_LINES = 50;

export interface PlaygroundWatchCallbacks {
  onRunning(): void | Promise<void>;
  /** `messages` are the stderr lines the mold wrote during this run (`msg_*`, debug output). */
  onResult(output: string, elapsed?: number, messages?: string[]): void | Promise<void>;
  onError(message: string, elapsed?: number): void | Promise<void>;
}

export interface PlaygroundWatchRunnerOptions {
  writeFile?: (filePath: string, data: string, encoding: "utf-8") => Promise<void>;
}

interface PendingFailure {
  generation: number;
  elapsed?: number;
  lines: string[];
}

export class PlaygroundWatchRunner {
  private proc: ChildProcessWithoutNullStreams | undefined;
  private tmpDir: string | undefined;
  private inputPath: string | undefined;
  private moldPath: string | undefined;
  private outputPath: string | undefined;
  private requestKey: string | undefined;
  private generation = 0;
  private pendingFailure: PendingFailure | undefined;
  private runMessages: string[] = [];
  private failureTimer: NodeJS.Timeout | undefined;
  private writeQueue = Promise.resolve();
  private lifecycleQueue = Promise.resolve();
  private lifecycleToken = 0;
  private callbacks: PlaygroundWatchCallbacks | undefined;
  private readonly writeFile: (filePath: string, data: string, encoding: "utf-8") => Promise<void>;

  constructor(options: PlaygroundWatchRunnerOptions = {}) {
    this.writeFile = options.writeFile ?? ((filePath, data, encoding) => fs.writeFile(filePath, data, encoding));
  }

  async startOrUpdate(
    request: ShapeArgsInput,
    files: PlaygroundWatchFiles,
    callbacks: PlaygroundWatchCallbacks,
  ): Promise<void> {
    const token = ++this.lifecycleToken;
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (token !== this.lifecycleToken) return;

    const task = this.lifecycleQueue
      .catch(() => {})
      .then(async () => {
        if (token !== this.lifecycleToken) return;
        const requestKey = stableWatchRequestKey(request, materializedMoldSourceKey(files));
        if (!this.proc || this.requestKey !== requestKey) {
          await this.restart(token, request, requestKey, files, callbacks);
          return;
        }

        this.clearPendingFailure();
        this.callbacks = callbacks;
        try {
          await this.writeFiles(files);
        } catch (error) {
          if (token === this.lifecycleToken) await this.stopActive();
          throw error;
        }
        if (token !== this.lifecycleToken) return;
        try {
          await callbacks.onRunning();
        } catch (error) {
          if (token === this.lifecycleToken) await this.stopActive();
          throw error;
        }
      });
    this.lifecycleQueue = task.catch(() => {});
    await task;
  }

  async stop(): Promise<void> {
    ++this.lifecycleToken;
    const task = this.lifecycleQueue.catch(() => {}).then(() => this.stopActive());
    this.lifecycleQueue = task.catch(() => {});
    await task;
  }

  private async stopActive(): Promise<void> {
    this.generation++;
    this.clearPendingFailure();
    this.runMessages = [];
    this.requestKey = undefined;
    this.inputPath = undefined;
    this.moldPath = undefined;
    this.outputPath = undefined;
    this.callbacks = undefined;
    this.writeQueue = Promise.resolve();

    const proc = this.proc;
    this.proc = undefined;
    if (proc && !proc.killed) {
      proc.kill();
    }

    const tmpDir = this.tmpDir;
    this.tmpDir = undefined;
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  private async restart(
    token: number,
    request: ShapeArgsInput,
    requestKey: string,
    files: PlaygroundWatchFiles,
    callbacks: PlaygroundWatchCallbacks,
  ): Promise<void> {
    await this.stopActive();

    const generation = ++this.generation;
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "fimod-playground-"));
    const inputPath = path.join(tmpDir, "input");
    const outputPath = path.join(tmpDir, "output");
    const effectiveRequest = { ...request };
    let moldPath: string | undefined;

    if (files.inlineScript) {
      moldPath = path.join(tmpDir, "inline.py");
      await this.writeFile(moldPath, materializeInlineScript(files.inlineScript.content), "utf-8");
      effectiveRequest.expression = undefined;
      effectiveRequest.mold = moldPath;
    } else if (files.localMold) {
      const moldName = path.basename(files.localMold.sourcePath) || "mold.py";
      moldPath = path.join(tmpDir, moldName);
      await this.writeFile(moldPath, files.localMold.content, "utf-8");
      effectiveRequest.mold = moldPath;
    }

    await this.writeFile(inputPath, files.input, "utf-8");

    if (token !== this.lifecycleToken) {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      return;
    }

    this.tmpDir = tmpDir;
    this.inputPath = inputPath;
    this.moldPath = moldPath;
    this.outputPath = outputPath;
    this.requestKey = requestKey;
    this.callbacks = callbacks;

    const args = buildShapeArgs({ ...effectiveRequest, inputPath, outputPath, watch: true });
    const bin = getFimodBinaryPath();
    const moldLabel = files.inlineScript ? "<inline-script>" : files.localMold ? "<playground-mold>" : undefined;
    getOutputChannel().appendLine(`> ${bin} ${displayWatchArgs(args, tmpDir, this.moldPath, moldLabel).join(" ")}`);

    const proc = spawn(bin, args);
    this.proc = proc;

    let stderrTail = "";
    // Only used to explain why the process stopped: the last lines are enough,
    // and keeping all of them would grow for the whole live session.
    const stderrLines: string[] = [];

    proc.stderr.on("data", (chunk: Buffer) => {
      stderrTail += chunk.toString("utf-8");
      const lines = stderrTail.split(/\r?\n/);
      stderrTail = lines.pop() ?? "";
      for (const line of lines) {
        if (line) {
          stderrLines.push(line);
          if (stderrLines.length > STOPPED_DETAIL_LINES) stderrLines.shift();
          this.handleStderrLine(line, generation);
        }
      }
    });

    proc.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf-8").trimEnd();
      if (text) {
        getOutputChannel().appendLine(`[watch stdout] ${text}`);
      }
    });

    proc.on("error", (err) => {
      if (this.generation !== generation) return;
      void this.callbacks?.onError(err.message);
    });

    proc.on("close", (code, signal) => {
      if (this.generation !== generation) return;
      this.proc = undefined;
      this.clearPendingFailure();
      const activeCallbacks = this.callbacks;
      this.callbacks = undefined;
      if (stderrTail) {
        stderrLines.push(stderrTail);
      }
      const detail = stderrLines.length > 0 ? stderrLines.join("\n") : `exit ${code ?? signal ?? "unknown"}`;
      void activeCallbacks?.onError(`Fimod watch stopped: ${detail}`);
    });

    try {
      await callbacks.onRunning();
    } catch (error) {
      if (token === this.lifecycleToken && this.proc === proc) await this.stopActive();
      throw error;
    }
  }

  private async writeFiles(files: PlaygroundWatchFiles): Promise<void> {
    const inputPath = this.inputPath;
    const moldPath = this.moldPath;
    if (!inputPath) return;
    this.writeQueue = this.writeQueue
      .catch(() => {})
      .then(async () => {
        if (moldPath && this.moldPath === moldPath) {
          if (files.inlineScript) {
            await this.writeFile(moldPath, materializeInlineScript(files.inlineScript.content), "utf-8");
          } else if (files.localMold) {
            await this.writeFile(moldPath, files.localMold.content, "utf-8");
          }
        }
        if (this.inputPath === inputPath) {
          await this.writeFile(inputPath, files.input, "utf-8");
        }
      });
    await this.writeQueue;
  }

  private handleStderrLine(line: string, generation: number): void {
    getOutputChannel().appendLine(line);

    // fimod writes a run's messages before its "[watch] run #N ok|failed" line.
    const ok = line.match(/^\[watch]\s+run #\d+ ok \((\d+)ms\)/);
    if (ok) {
      this.clearPendingFailure();
      const messages = this.runMessages;
      this.runMessages = [];
      void this.emitResult(generation, Number.parseInt(ok[1], 10), messages);
      return;
    }

    const failed = line.match(/^\[watch]\s+run #\d+ failed \((\d+)ms\)/);
    if (failed) {
      this.runMessages = [];
      this.pendingFailure = {
        generation,
        elapsed: Number.parseInt(failed[1], 10),
        lines: [line],
      };
      this.scheduleFailure();
      return;
    }

    if (this.pendingFailure?.generation === generation) {
      this.pendingFailure.lines.push(line);
      this.scheduleFailure();
      return;
    }

    if (this.generation === generation && !line.startsWith("[watch]")) {
      this.runMessages.push(line);
    }
  }

  private async emitResult(generation: number, elapsed: number, messages: string[]): Promise<void> {
    if (this.generation !== generation || !this.outputPath) return;
    const callbacks = this.callbacks;
    if (!callbacks) return;
    try {
      const output = await fs.readFile(this.outputPath, "utf-8");
      if (this.generation === generation && this.callbacks === callbacks) {
        await callbacks.onResult(output, elapsed, messages);
      }
    } catch (e) {
      if (this.generation === generation && this.callbacks === callbacks) {
        await callbacks.onError(e instanceof Error ? e.message : String(e), elapsed);
      }
    }
  }

  private scheduleFailure(): void {
    if (this.failureTimer) {
      clearTimeout(this.failureTimer);
    }
    const callbacks = this.callbacks;
    this.failureTimer = setTimeout(() => {
      const failure = this.pendingFailure;
      this.pendingFailure = undefined;
      this.failureTimer = undefined;
      if (!failure || !callbacks || this.callbacks !== callbacks || this.generation !== failure.generation) return;
      void callbacks.onError(failure.lines.join("\n"), failure.elapsed);
    }, 100);
  }

  private clearPendingFailure(): void {
    if (this.failureTimer) {
      clearTimeout(this.failureTimer);
      this.failureTimer = undefined;
    }
    this.pendingFailure = undefined;
  }
}
