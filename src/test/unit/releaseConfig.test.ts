import * as assert from "assert";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const rootDir = path.resolve(__dirname, "../../..");

function readRootFile(relativePath: string): string {
  return fs.readFileSync(path.join(rootDir, relativePath), "utf8");
}

function runVersionVerifier(tag: string) {
  return spawnSync(process.execPath, [path.join(rootDir, "scripts/verify-release-version.mjs"), tag], {
    cwd: rootDir,
    encoding: "utf8",
  });
}

function runVersionVerifierForManifest(version: string, tag: string) {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fimod-release-version-"));

  try {
    const scriptsDir = path.join(fixtureRoot, "scripts");
    fs.mkdirSync(scriptsDir);
    fs.copyFileSync(
      path.join(rootDir, "scripts/verify-release-version.mjs"),
      path.join(scriptsDir, "verify-release-version.mjs"),
    );
    fs.writeFileSync(path.join(fixtureRoot, "package.json"), JSON.stringify({ version }));
    return spawnSync(process.execPath, [path.join(scriptsDir, "verify-release-version.mjs"), tag], {
      cwd: fixtureRoot,
      encoding: "utf8",
    });
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
}

suite("release configuration", () => {
  test("accepts only the release tag matching package.json", () => {
    const manifest = JSON.parse(readRootFile("package.json")) as { version: string };
    const expectedTag = `v${manifest.version}`;

    const matching = runVersionVerifier(expectedTag);
    assert.strictEqual(matching.status, 0, matching.stderr);
    assert.ok(matching.stdout.includes(`Release tag verified: ${expectedTag}`));

    const mismatched = runVersionVerifier(`${expectedTag}.invalid`);
    assert.strictEqual(mismatched.status, 1);
    assert.match(mismatched.stderr, /Release tag mismatch:/);
  });

  test("accepts an exact prerelease tag and classifies it as a prerelease", () => {
    const prerelease = runVersionVerifierForManifest("1.2.3-rc.4", "v1.2.3-rc.4");
    const workflow = readRootFile(".github/workflows/release.yml");

    assert.strictEqual(prerelease.status, 0, prerelease.stderr);
    assert.ok(workflow.includes("prerelease: ${{ contains(github.ref_name, '-') }}"));
  });

  test("routes Taskfile packaging through the canonical npm command", () => {
    const taskfile = readRootFile("Taskfile.yml");
    const packageStart = taskfile.indexOf("  package:\n");
    const packageEnd = taskfile.indexOf("\n  quality-gate:\n", packageStart);
    const packageTask = taskfile.slice(packageStart, packageEnd);

    assert.ok(packageStart >= 0 && packageEnd > packageStart, "package task should exist");
    assert.match(packageTask, /- npm run package/);
    assert.doesNotMatch(packageTask, /vsce package/);
  });

  test("runs the Taskfile quality gate sequentially", () => {
    const taskfile = readRootFile("Taskfile.yml");
    const qualityGate = taskfile.slice(taskfile.indexOf("  quality-gate:\n"));
    const commands = ["npm run typecheck", "npm run lint", "npm test", "npm run package"];
    let previousIndex = -1;

    for (const command of commands) {
      const commandIndex = qualityGate.indexOf(command);
      assert.ok(commandIndex > previousIndex, `${command} should run after the previous quality-gate command`);
      previousIndex = commandIndex;
    }

    assert.doesNotMatch(qualityGate, /deps: \[typecheck, lint, test, package\]/);
  });

  test("verifies the pushed tag before the release artifact is built", () => {
    const workflow = readRootFile(".github/workflows/release.yml");
    const verifyIndex = workflow.indexOf('npm run verify:release-version -- "$GITHUB_REF_NAME"');
    const mainGuardIndex = workflow.indexOf('git merge-base --is-ancestor "$GITHUB_SHA" origin/main');
    const packageIndex = workflow.indexOf("npm run package");

    assert.ok(workflow.includes("fetch-depth: 0"), "stable release guard needs the main branch history");
    assert.ok(verifyIndex >= 0, "release workflow should verify the pushed tag");
    assert.ok(mainGuardIndex > verifyIndex, "stable tags should be checked against main after version validation");
    assert.ok(workflow.includes("if: ${{ !contains(github.ref_name, '-') }}"));
    assert.ok(packageIndex > mainGuardIndex, "release guards should run before packaging");
  });
});
