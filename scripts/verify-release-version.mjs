import fs from "node:fs";

const tag = process.argv[2] ?? process.env.GITHUB_REF_NAME;

if (!tag) {
  console.error("Usage: npm run verify:release-version -- vX.Y.Z");
  process.exit(2);
}

const manifestUrl = new URL("../package.json", import.meta.url);
const manifest = JSON.parse(fs.readFileSync(manifestUrl, "utf8"));

if (typeof manifest.version !== "string" || manifest.version.length === 0) {
  console.error("package.json must contain a non-empty string version.");
  process.exit(2);
}

const expectedTag = `v${manifest.version}`;

if (tag !== expectedTag) {
  console.error(`Release tag mismatch: expected "${expectedTag}" from package.json, received "${tag}".`);
  process.exit(1);
}

console.log(`Release tag verified: ${tag} matches package.json version ${manifest.version}.`);
