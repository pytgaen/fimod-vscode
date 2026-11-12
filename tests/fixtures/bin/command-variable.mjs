#!/usr/bin/env node

import { appendFileSync, readFileSync } from "node:fs";

const [countPath, ...options] = process.argv.slice(2);
if (!countPath || options.length === 0) process.exit(2);

let count = 0;
try {
  count = readFileSync(countPath, "utf8").split("\n").filter(Boolean).length;
} catch {
  // The first execution creates the counter file.
}

appendFileSync(countPath, "run\n");
process.stdout.write(`${options[Math.min(count, options.length - 1)]}\n`);
