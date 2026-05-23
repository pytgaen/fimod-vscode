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

export interface PlaygroundWatchCallbacks {
  onRunning(): void | Promise<void>;
  onResult(output: string, elapsed?: number): void | Promise<void>;
  onError(message: string, elapsed?: number): void | Promise<void>;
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
  private failureTimer: NodeJS.Timeout | undefined;
  private writeQueue = Promise.resolve();

  async startOrUpdate(
    request: ShapeArgsInput,
    files: PlaygroundWatchFiles,
    callbacks: PlaygroundWatchCallbacks,
  ): Promise<void> {
    const requestKey = stableWatchRequestKey(request, materializedMoldSourceKey(files));
    if (!this.proc || this.requestKey !== requestKey) {
      await this.restart(request, requestKey, files, callbacks);
      return;
    }

    await this.writeFiles(files);
    await callbacks.onRunning();
  }

  async stop(): Promise<void> {
    this.generation++;
    this.clearPendingFailure();
    this.requestKey = undefined;
    this.inputPath = undefined;
    this.moldPath = undefined;
    this.outputPath = undefined;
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
    request: ShapeArgsInput,
    requestKey: string,
    files: PlaygroundWatchFiles,
    callbacks: PlaygroundWatchCallbacks,
  ): Promise<void> {
    await this.stop();

    const generation = ++this.generation;
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "fimod-playground-"));
    const inputPath = path.join(tmpDir, "input");
    const outputPath = path.join(tmpDir, "output");
    const effectiveRequest = { ...request };

    if (files.inlineScript) {
      const moldPath = path.join(tmpDir, "inline.py");
      await fs.writeFile(moldPath, materializeInlineScript(files.inlineScript.content), "utf-8");
      this.moldPath = moldPath;
      effectiveRequest.expression = undefined;
      effectiveRequest.mold = moldPath;
    } else if (files.localMold) {
      const moldName = path.basename(files.localMold.sourcePath) || "mold.py";
      const moldPath = path.join(tmpDir, moldName);
      await fs.writeFile(moldPath, files.localMold.content, "utf-8");
      this.moldPath = moldPath;
      effectiveRequest.mold = moldPath;
    }

    await fs.writeFile(inputPath, files.input, "utf-8");

    this.tmpDir = tmpDir;
    this.inputPath = inputPath;
    this.outputPath = outputPath;
    this.requestKey = requestKey;

    const args = buildShapeArgs({ ...effectiveRequest, inputPath, outputPath, watch: true });
    const bin = getFimodBinaryPath();
    const moldLabel = files.inlineScript ? "<inline-script>" : files.localMold ? "<playground-mold>" : undefined;
    getOutputChannel().appendLine(`> ${bin} ${displayWatchArgs(args, tmpDir, this.moldPath, moldLabel).join(" ")}`);

    const proc = spawn(bin, args);
    this.proc = proc;

    await callbacks.onRunning();

    let stderrTail = "";
    const stderrLines: string[] = [];

    proc.stderr.on("data", (chunk: Buffer) => {
      stderrTail += chunk.toString("utf-8");
      const lines = stderrTail.split(/\r?\n/);
      stderrTail = lines.pop() ?? "";
      for (const line of lines) {
        if (line) {
          stderrLines.push(line);
          this.handleStderrLine(line, generation, callbacks);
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
      void callbacks.onError(err.message);
    });

    proc.on("close", (code, signal) => {
      if (this.generation !== generation) return;
      this.proc = undefined;
      this.clearPendingFailure();
      if (stderrTail) {
        stderrLines.push(stderrTail);
      }
      const detail = stderrLines.length > 0 ? stderrLines.join("\n") : `exit ${code ?? signal ?? "unknown"}`;
      void callbacks.onError(`Fimod watch stopped: ${detail}`);
    });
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
            await fs.writeFile(moldPath, materializeInlineScript(files.inlineScript.content), "utf-8");
          } else if (files.localMold) {
            await fs.writeFile(moldPath, files.localMold.content, "utf-8");
          }
        }
        if (this.inputPath === inputPath) {
          await fs.writeFile(inputPath, files.input, "utf-8");
        }
      });
    await this.writeQueue;
  }

  private handleStderrLine(line: string, generation: number, callbacks: PlaygroundWatchCallbacks): void {
    getOutputChannel().appendLine(line);

    const ok = line.match(/^\[watch]\s+run #\d+ ok \((\d+)ms\)/);
    if (ok) {
      this.clearPendingFailure();
      void this.emitResult(generation, Number.parseInt(ok[1], 10), callbacks);
      return;
    }

    const failed = line.match(/^\[watch]\s+run #\d+ failed \((\d+)ms\)/);
    if (failed) {
      this.pendingFailure = {
        generation,
        elapsed: Number.parseInt(failed[1], 10),
        lines: [line],
      };
      this.scheduleFailure(callbacks);
      return;
    }

    if (this.pendingFailure?.generation === generation) {
      this.pendingFailure.lines.push(line);
      this.scheduleFailure(callbacks);
    }
  }

  private async emitResult(generation: number, elapsed: number, callbacks: PlaygroundWatchCallbacks): Promise<void> {
    if (this.generation !== generation || !this.outputPath) return;
    try {
      const output = await fs.readFile(this.outputPath, "utf-8");
      if (this.generation === generation) {
        await callbacks.onResult(output, elapsed);
      }
    } catch (e) {
      if (this.generation === generation) {
        await callbacks.onError(e instanceof Error ? e.message : String(e), elapsed);
      }
    }
  }

  private scheduleFailure(callbacks: PlaygroundWatchCallbacks): void {
    if (this.failureTimer) {
      clearTimeout(this.failureTimer);
    }
    this.failureTimer = setTimeout(() => {
      const failure = this.pendingFailure;
      this.pendingFailure = undefined;
      this.failureTimer = undefined;
      if (!failure || this.generation !== failure.generation) return;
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
