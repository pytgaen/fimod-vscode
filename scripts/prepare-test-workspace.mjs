import path from "path";
import { writeFileSync, mkdirSync } from "fs";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const fakeBin = path.join(root, "tests", "fixtures", "bin", "fake-fimod.mjs");
const testBin = process.env.FIMOD_TEST_BINARY || fakeBin;
const settingsDir = path.join(root, "tests", "fixtures", "workspace", ".vscode");

mkdirSync(settingsDir, { recursive: true });
writeFileSync(
  path.join(settingsDir, "settings.json"),
  JSON.stringify(
    {
      "fimod.binaryPath": testBin,
      "fimod.binary.autoCheckUpdates": false,
      "fimod.registry.autoRefresh": false,
    },
    null,
    2,
  ),
);
console.log(`Test workspace configured: binaryPath=${testBin}`);
