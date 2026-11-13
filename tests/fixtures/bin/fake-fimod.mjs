#!/usr/bin/env node
// Fake fimod binary for integration tests.
// Behaviour is controlled by FAKE_FIMOD_MODE env var (default: "ok").

import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

// Subset of fimod's `# fimod: arg=name[:type[?][=default]] "description"` directive.
function parseArgDirectives(source) {
  const result = [];
  for (const line of source.split("\n")) {
    const m = line.match(/^#\s*fimod:\s*arg=(\w+)(?::(\w+)(\?)?(?:=(\S+))?)?\s*(?:"([^"]*)")?/);
    if (!m) continue;
    const [, name, type, optional, defaultValue, description] = m;
    result.push({
      name,
      description: description ?? "",
      ...(type ? { type, optional: Boolean(optional) } : {}),
      ...(defaultValue !== undefined ? { default: defaultValue } : {}),
    });
  }
  return result;
}

const args = process.argv.slice(2);
if (args[0] === "--debug") {
  args.shift();
}
const mode = process.env.FAKE_FIMOD_MODE ?? "ok";

// Error output mirrors fimod 0.12: `Error: <context>` then a `Caused by:` chain,
// with the most specific cause on the last line.
function handleShape() {
  if (mode === "error") {
    process.stderr.write("Error: something went wrong\n");
    process.exit(1);
  }
  if (mode === "traceback-error") {
    process.stderr.write("Error: in step 1/1 (upper.py)\n\nCaused by:\n");
    process.stderr.write("    Python error in mold:\n");
    process.stderr.write("    Traceback (most recent call last):\n");
    process.stderr.write('      File "upper.py", line 4, in transform\n');
    process.stderr.write("    ValueError: boom\n");
    process.exit(1);
  }
  const inputIndex = args.indexOf("-i");
  if (inputIndex >= 0 && args[inputIndex + 1]) {
    writeShapeOutput(readFileSync(args[inputIndex + 1], "utf8"));
    return;
  }

  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => (input += chunk));
  process.stdin.on("end", () => writeShapeOutput(input));
}

function writeShapeOutput(input) {
  let delayMs = 0;
  let output = input;
  let startedPath;
  let cancelledPath;
  let completedPath;
  try {
    const parsed = JSON.parse(input);
    delayMs = Number(parsed.__delay_ms ?? 0);
    startedPath = parsed.__started_path;
    cancelledPath = parsed.__cancelled_path;
    completedPath = parsed.__completed_path;
    if (process.env.FAKE_FIMOD_ECHO_TRANSFORM === "1") {
      const moldIndex = args.indexOf("-m");
      const expressionIndex = args.indexOf("-e");
      parsed.__transform =
        moldIndex >= 0 ? args[moldIndex + 1] : expressionIndex >= 0 ? `expr:${args[expressionIndex + 1]}` : "none";
    }
    output = JSON.stringify(parsed, null, 2) + "\n";
  } catch {
    // Preserve non-JSON input as-is.
  }
  if (process.env.FAKE_FIMOD_ECHO_ARGS === "1") {
    output = JSON.stringify({ args }) + "\n";
  }

  let finished = false;
  const cancel = () => {
    if (finished) return;
    finished = true;
    if (cancelledPath) writeFileSync(cancelledPath, "cancelled\n");
    process.exit(130);
  };
  process.once("SIGTERM", cancel);
  process.once("SIGINT", cancel);
  if (startedPath) writeFileSync(startedPath, "started\n");

  setTimeout(
    () => {
      if (finished) return;
      finished = true;
      if (completedPath) writeFileSync(completedPath, "completed\n");
      // Messages a mold would write with msg_* (stderr), as fimod does on success.
      if (process.env.FAKE_FIMOD_STDERR) process.stderr.write(process.env.FAKE_FIMOD_STDERR + "\n");
      // Exit only once stdout is flushed: exiting right after write() truncates
      // outputs larger than the pipe buffer.
      process.stdout.write(output, () => process.exit(0));
    },
    Math.max(0, delayMs),
  );
}

if (args[0] === "--version") {
  setTimeout(
    () => {
      process.stdout.write(`fimod ${process.env.FAKE_FIMOD_VERSION ?? "1.2.3"}\n`);
      process.exit(0);
    },
    Math.max(0, Number(process.env.FAKE_FIMOD_VERSION_DELAY_MS ?? 0)),
  );
} else if (args[0] === "mold" && args[1] === "list") {
  if (mode === "error") {
    process.stderr.write("Error: something went wrong\n");
    process.exit(1);
  }
  const molds = [
    { name: "test-mold", registry: "local", priority: "P0", description: "A test mold" },
    { name: "shared", registry: "primary", priority: "P10", description: "Shared mold (primary)" },
    { name: "shared", registry: "secondary", priority: "P99", description: "Shared mold (secondary)" },
  ];
  setTimeout(
    () => {
      process.stdout.write(JSON.stringify(molds) + "\n");
      process.exit(0);
    },
    Math.max(0, Number(process.env.FAKE_FIMOD_LIST_DELAY_MS ?? 0)),
  );
} else if (args[0] === "mold" && args[1] === "show") {
  const registryIndex = args.indexOf("--registry");
  const registry = registryIndex >= 0 ? args[registryIndex + 1] : null;
  const pathIndex = args.indexOf("--path");
  if (pathIndex >= 0) {
    const file = args[pathIndex + 1];
    const source = readFileSync(file, "utf8");
    process.stdout.write(
      JSON.stringify({
        name: basename(file).replace(/\.py$/, ""),
        registry: null,
        description: source.match(/"""([\s\S]*?)"""/)?.[1]?.trim() ?? "",
        source_path: file,
        readme_path: null,
        input_format: null,
        output_format: null,
        args: parseArgDirectives(source),
      }) + "\n",
    );
    process.exit(0);
  }
  process.stdout.write(
    JSON.stringify({
      name: args[2] ?? "test-mold",
      registry,
      description: "A test mold",
      args: [],
    }) + "\n",
  );
  process.exit(0);
} else if (args[0] === "shape") {
  handleShape();
} else {
  process.stderr.write(`[error] unknown command: ${args[0] ?? "(none)"}\n`);
  process.exit(2);
}
