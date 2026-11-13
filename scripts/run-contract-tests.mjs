// Run the fimod CLI contract suite against a real fimod binary.
//
// Usage: npm run test:contract
//        FIMOD_CONTRACT_BINARY=/path/to/fimod npm run test:contract
//
// The binary defaults to `fimod` found on PATH. The suite isolates HOME and
// FIMOD_CACHE_DIR, so it reads no user registry and needs no network.
import { accessSync, constants } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

function findOnPath(name) {
  const exe = process.platform === "win32" ? `${name}.exe` : name;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, exe);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // keep looking
    }
  }
  return undefined;
}

const binary = process.env.FIMOD_CONTRACT_BINARY || findOnPath("fimod");
if (!binary) {
  console.error("No fimod binary found on PATH. Set FIMOD_CONTRACT_BINARY to the binary to test.");
  process.exit(1);
}
console.log(`fimod contract tests against ${binary}`);

const result = spawnSync("npx", ["vscode-test", "--grep", "fimod CLI contract"], {
  stdio: "inherit",
  env: { ...process.env, FIMOD_CONTRACT_BINARY: binary },
  shell: process.platform === "win32",
});
process.exit(result.status ?? 1);
