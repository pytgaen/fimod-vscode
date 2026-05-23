export interface ShapeArgsInput {
  debug?: boolean;
  inputPath?: string;
  outputPath?: string;
  mold?: string;
  expression?: string;
  inputFormat?: string;
  outputFormat?: string;
  moldArgs?: string[];
  watch?: boolean;
}

export function buildShapeArgs(input: ShapeArgsInput): string[] {
  const out = ["shape"];
  if (input.debug) {
    out.push("--debug");
  }
  if (input.inputPath) {
    out.push("-i", input.inputPath);
  }
  if (input.inputFormat) {
    out.push("--input-format", input.inputFormat);
  }
  if (input.outputFormat) {
    out.push("--output-format", input.outputFormat);
  }
  for (const pair of input.moldArgs ?? []) {
    const trimmed = pair.trim();
    if (trimmed) {
      out.push("--arg", trimmed);
    }
  }
  if (input.expression !== undefined) {
    out.push("-e", input.expression);
  } else if (input.mold !== undefined) {
    out.push("-m", input.mold);
  }
  if (input.outputPath) {
    out.push("-o", input.outputPath);
  }
  if (input.watch) {
    out.push("--watch");
  }
  return out;
}
