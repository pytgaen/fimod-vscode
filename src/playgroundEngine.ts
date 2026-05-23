import { extractErrorDetails, extractErrorSummary, runFimod } from "./fimod.js";
import { buildShapeArgs, ShapeArgsInput } from "./fimodArgs.js";

export interface PlaygroundRunRequest extends ShapeArgsInput {
  input?: string;
}

export type PlaygroundRunResult =
  | { kind: "ok"; output: string; exitCode: 0 }
  | { kind: "error"; errorText: string; errorSummary: string; errorDetails: string; exitCode: number };

export async function runPlayground(req: PlaygroundRunRequest): Promise<PlaygroundRunResult> {
  const args = buildShapeArgs(req);
  const result = await runFimod(args, req.input);
  if (result.exitCode !== 0) {
    const errorSummary = extractErrorSummary(result);
    const errorDetails = extractErrorDetails(result);
    const errorText = errorDetails === errorSummary ? errorSummary : `${errorSummary}\n\n${errorDetails}`;
    return { kind: "error", errorText, errorSummary, errorDetails, exitCode: result.exitCode };
  }
  return { kind: "ok", output: result.stdout, exitCode: 0 };
}
