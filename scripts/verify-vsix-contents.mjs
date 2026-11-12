import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yauzl from "yauzl";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf-8"));
const vsixPath = path.resolve(process.argv[2] ?? path.join(root, `${manifest.name}-${manifest.version}.vsix`));
const expected = new Set([
  "[Content_Types].xml",
  "extension.vsixmanifest",
  "extension/LICENSE.txt",
  "extension/changelog.md",
  "extension/package.json",
  "extension/readme.md",
  "extension/assets/icon.png",
  "extension/dist/codicon.css",
  "extension/dist/codicon.ttf",
  "extension/dist/extension.js",
  "extension/dist/hljs.js",
  "extension/docs/molds.md",
  "extension/docs/playground.md",
  "extension/docs/troubleshooting.md",
  "extension/docs/usage.md",
  "extension/media/fimod-icon.svg",
]);

function readEntries(file) {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) {
        reject(error ?? new Error(`Could not open ${file}`));
        return;
      }

      const entries = [];
      zip.on("entry", (entry) => {
        if (!entry.fileName.endsWith("/")) entries.push(entry.fileName);
        zip.readEntry();
      });
      zip.on("end", () => resolve(entries));
      zip.on("error", reject);
      zip.readEntry();
    });
  });
}

const entries = await readEntries(vsixPath);
const unexpected = entries.filter((entry) => !expected.has(entry));
const missing = [...expected].filter((entry) => !entries.includes(entry));

if (unexpected.length > 0 || missing.length > 0) {
  console.error(`Unexpected VSIX content in ${path.basename(vsixPath)}:`);
  for (const entry of unexpected) console.error(`- unexpected: ${entry}`);
  for (const entry of missing) console.error(`- missing: ${entry}`);
  process.exitCode = 1;
} else {
  console.log(`VSIX content verified: ${entries.length} expected files in ${path.basename(vsixPath)}`);
}
