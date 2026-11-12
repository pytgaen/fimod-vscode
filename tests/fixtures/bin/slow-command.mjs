#!/usr/bin/env node

import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const selfPath = fileURLToPath(import.meta.url);
const args = process.argv.slice(2);

function mark(path, value) {
  if (path) writeFileSync(path, `${value}\n`);
}

function runWorker([startedPath, cancelledPath, completedPath, rawDelay]) {
  const delayMs = Number(rawDelay ?? 1_000);
  let finished = false;

  function cancel() {
    if (finished) return;
    finished = true;
    mark(cancelledPath, "cancelled");
    process.exit(130);
  }

  mark(startedPath, "started");
  process.once("SIGTERM", cancel);
  process.once("SIGINT", cancel);

  setTimeout(
    () => {
      if (finished) return;
      finished = true;
      mark(completedPath, "completed");
      process.stdout.write("completed\n");
    },
    Math.max(0, delayMs),
  );
}

function runParent(workerArgs) {
  const child = spawn(process.execPath, [selfPath, "--worker", ...workerArgs], { stdio: "inherit" });
  child.on("error", (error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
  child.on("exit", (code) => process.exit(code ?? 1));
}

if (args[0] === "--worker") {
  runWorker(args.slice(1));
} else {
  runParent(args);
}
