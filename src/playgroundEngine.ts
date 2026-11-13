import { extractErrorDetails, extractErrorSummary, runFimod } from "./fimod.js";
import { buildShapeArgs, ShapeArgsInput } from "./fimodArgs.js";
import * as path from "node:path";
import * as os from "node:os";
import { mkdtemp, writeFile, rm } from "node:fs/promises";

export interface PlaygroundRunRequest extends ShapeArgsInput {
  input?: string;
  signal?: AbortSignal;
}

export type PlaygroundRunResult =
  | { kind: "ok"; output: string; exitCode: 0; messages: string[] }
  | { kind: "error"; errorText: string; errorSummary: string; errorDetails: string; exitCode: number };

export async function runPlayground(
  req: PlaygroundRunRequest,
  localMold?: { sourcePath: string; content: string },
): Promise<PlaygroundRunResult> {
  if (!localMold || req.mold !== localMold.sourcePath) return executePlayground(req);
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "fimod-playground-mold-"));
  try {
    const mold = path.join(tmpDir, path.basename(localMold.sourcePath) || "mold.py");
    await writeFile(mold, localMold.content, "utf-8");
    return await executePlayground({ ...req, mold });
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function executePlayground(req: PlaygroundRunRequest): Promise<PlaygroundRunResult> {
  const args = buildShapeArgs(req);
  const result = await runFimod(args, req.input, { signal: req.signal });
  if (result.exitCode !== 0) {
    const errorSummary = extractErrorSummary(result);
    const errorDetails = extractErrorDetails(result);
    const errorText = errorDetails === errorSummary ? errorSummary : `${errorSummary}\n\n${errorDetails}`;
    return { kind: "error", errorText, errorSummary, errorDetails, exitCode: result.exitCode };
  }
  // On success, stderr only carries what the mold reported (msg_*, debug output).
  const messages = result.stderr.split(/\r?\n/).filter((line) => line.trim());
  return { kind: "ok", output: result.stdout, exitCode: 0, messages };
}
