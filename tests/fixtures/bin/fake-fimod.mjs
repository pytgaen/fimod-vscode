#!/usr/bin/env node
// Fake fimod binary for integration tests.
// Behaviour is controlled by FAKE_FIMOD_MODE env var (default: "ok").

import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
if (args[0] === "--debug") {
  args.shift();
}
const mode = process.env.FAKE_FIMOD_MODE ?? "ok";

function handleShape() {
  if (mode === "error") {
    process.stderr.write("[FAIL] something went wrong\n");
    process.exit(1);
  }
  if (mode === "traceback-error") {
    process.stderr.write("[FAIL] transform failed\n");
    process.stderr.write("Traceback (most recent call last):\n");
    process.stderr.write('  File "upper.py", line 4, in shape\n');
    process.stderr.write("ValueError: boom\n");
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
      try {
        if (completedPath) writeFileSync(completedPath, "completed\n");
        process.stdout.write(output);
      } finally {
        process.exit(0);
      }
    },
    Math.max(0, delayMs),
  );
}

if (args[0] === "--version") {
  setTimeout(
    () => {
      process.stdout.write("fimod 1.2.3\n");
      process.exit(0);
    },
    Math.max(0, Number(process.env.FAKE_FIMOD_VERSION_DELAY_MS ?? 0)),
  );
} else if (args[0] === "mold" && args[1] === "list") {
  if (mode === "error") {
    process.stderr.write("[FAIL] something went wrong\n");
    process.exit(1);
  }
  const molds = [{ name: "test-mold", description: "A test mold", source: "local" }];
  process.stdout.write(JSON.stringify(molds) + "\n");
  process.exit(0);
} else if (args[0] === "mold" && args[1] === "show") {
  const registryIndex = args.indexOf("--registry");
  const registry = registryIndex >= 0 ? args[registryIndex + 1] : undefined;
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
