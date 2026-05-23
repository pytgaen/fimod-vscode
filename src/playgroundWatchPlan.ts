import * as path from "node:path";
import type { ShapeArgsInput } from "./fimodArgs.js";

export interface PlaygroundWatchFiles {
  input: string;
  inlineScript?: {
    content: string;
  };
  localMold?: {
    sourcePath: string;
    content: string;
  };
}

export function materializedMoldSourceKey(files: PlaygroundWatchFiles): string | undefined {
  if (files.inlineScript) {
    return "inline-script";
  }
  return files.localMold?.sourcePath;
}

export function stableWatchRequestKey(request: ShapeArgsInput, bufferedMoldSource?: string): string {
  return JSON.stringify({
    inputFormat: request.inputFormat,
    outputFormat: request.outputFormat,
    debug: request.debug,
    moldArgs: request.moldArgs ?? [],
    mold: bufferedMoldSource === "inline-script" ? "inline-script" : request.mold,
    bufferedMoldSource: bufferedMoldSource ?? null,
    expression: bufferedMoldSource === "inline-script" ? true : request.expression,
  });
}

export function displayWatchArgs(
  args: string[],
  tmpDir: string,
  materializedMoldPath?: string,
  materializedMoldLabel?: string,
): string[] {
  return args.map((arg) => {
    if (arg === materializedMoldPath) {
      return materializedMoldLabel ?? "<playground-mold>";
    }
    if (arg === path.join(tmpDir, "input")) {
      return "<playground-input>";
    }
    if (arg === path.join(tmpDir, "output")) {
      return "<playground-output>";
    }
    return arg;
  });
}
