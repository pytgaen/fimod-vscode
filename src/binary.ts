import * as vscode from "vscode";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import * as http from "node:http";
import * as https from "node:https";
import * as crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getOutputChannel, getVersion, invalidateFimodVersionGuard } from "./fimod.js";
import {
  getBinaryName,
  httpGet,
  isNewerVersion,
  isVersionAtLeast,
  MIN_FIMOD_VERSION,
  parseFimodVersion,
  requireSha256Checksum,
  stripV,
} from "./util.js";
import { refreshVersion } from "./statusBar.js";
import { configuredBinaryDownloadLimits, configuredHttpOptions, type BinaryDownloadLimits } from "./httpSettings.js";

/** globalState key: the user declined the managed-binary download prompt. */
const DOWNLOAD_DECLINED_KEY = "fimod.binary.downloadDeclined";

const REPO = "pytgaen/fimod";
const RELEASES_BASE = `https://github.com/${REPO}/releases`;

/**
 * The managed binary is fimod's `fast` build: it is not UPX-packed, so each
 * invocation starts in a few milliseconds instead of a few hundred. The extension
 * spawns fimod for every action, which makes start-up time the dominant cost.
 */
const MANAGED_BUILD_PREFIX = "fimod-fast";

export interface Target {
  triple: string;
  ext: "tar.gz" | "zip";
  /** Name of the installed binary, under `<storage>/bin`. */
  binName: string;
  /** Name of the binary inside the release archive. */
  archiveBinName: string;
}

export function detectTarget(platform: string = process.platform, arch: string = process.arch): Target | null {
  const exe = platform === "win32" ? ".exe" : "";
  const names = { binName: `fimod${exe}`, archiveBinName: `${MANAGED_BUILD_PREFIX}${exe}` };

  if (platform === "linux" && arch === "x64") {
    return { triple: "x86_64-unknown-linux-musl", ext: "tar.gz", ...names };
  }
  if (platform === "linux" && arch === "arm64") {
    return { triple: "aarch64-unknown-linux-musl", ext: "tar.gz", ...names };
  }
  if (platform === "darwin" && arch === "arm64") {
    return { triple: "aarch64-apple-darwin", ext: "tar.gz", ...names };
  }
  if (platform === "win32" && arch === "x64") {
    return { triple: "x86_64-pc-windows-msvc", ext: "zip", ...names };
  }
  return null;
}

/** Release asset holding the managed build for a version tag such as `v0.13.0`. */
export function managedAssetName(version: string, target: Target): string {
  return `${MANAGED_BUILD_PREFIX}-${version}-${target.triple}.${target.ext}`;
}

/** Extract the managed binary from a release archive; returns its extracted path. */
export async function extractManagedBinary(archive: string, destDir: string, target: Target): Promise<string> {
  if (target.ext === "tar.gz") {
    await extractTarGz(archive, destDir, target.archiveBinName);
  } else {
    await extractZip(archive, destDir, target.archiveBinName);
  }
  return path.join(destDir, target.archiveBinName);
}

export function getManagedBinaryPath(ctx: vscode.ExtensionContext): string {
  return path.join(ctx.globalStorageUri.fsPath, "bin", getBinaryName());
}

export function managedBinaryExists(ctx: vscode.ExtensionContext): boolean {
  try {
    fs.accessSync(getManagedBinaryPath(ctx), fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function downloadToFile(
  url: string,
  dest: string,
  limits: BinaryDownloadLimits,
  progress?: vscode.Progress<{ message?: string; increment?: number }>,
  redirects = 5,
): Promise<void> {
  const partPath = `${dest}.part`;
  await fsp.rm(partPath, { force: true });
  try {
    await downloadResponseToFile(url, partPath, limits, progress, redirects);
    await replaceDownloadedFile(partPath, dest);
  } catch (error) {
    await fsp.rm(partPath, { force: true }).catch(() => {});
    throw error;
  }
}

async function replaceDownloadedFile(partPath: string, dest: string): Promise<void> {
  const backupPath = `${dest}.backup-${process.pid}-${crypto.randomUUID()}`;
  let hadDestination = false;
  try {
    await fsp.rename(dest, backupPath);
    hadDestination = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  try {
    await fsp.rename(partPath, dest);
  } catch (error) {
    if (hadDestination) await fsp.rename(backupPath, dest).catch(() => {});
    throw error;
  }

  if (hadDestination) await fsp.rm(backupPath, { force: true });
}

function downloadResponseToFile(
  url: string,
  partPath: string,
  limits: BinaryDownloadLimits,
  progress?: vscode.Progress<{ message?: string; increment?: number }>,
  redirects = 5,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith("https") ? https : http;
    let done = false;
    let timeout: NodeJS.Timeout | undefined;
    let response: http.IncomingMessage | undefined;
    let file: fs.WriteStream | undefined;
    const request = mod.get(url, { headers: { "User-Agent": "fimod-vscode" } }, (res) => {
      response = res;
      resetTimeout();
      const status = res.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirects > 0) {
        const next = new URL(res.headers.location, url).toString();
        done = true;
        clearTimeoutHandle();
        res.destroy();
        downloadResponseToFile(next, partPath, limits, progress, redirects - 1).then(resolve, reject);
        return;
      }
      if (status !== 200) {
        res.resume();
        fail(new Error(`HTTP ${status} for ${url}`));
        return;
      }

      const total = Number(res.headers["content-length"] ?? 0);
      if (Number.isFinite(total) && total > limits.maxBytes) {
        fail(new Error(`Fimod download exceeded ${limits.maxBytes} bytes: ${url}`));
        return;
      }

      let received = 0;
      let lastPct = 0;
      file = fs.createWriteStream(partPath);
      res.on("data", (chunk: Buffer) => {
        resetTimeout();
        received += chunk.length;
        if (received > limits.maxBytes) {
          fail(new Error(`Fimod download exceeded ${limits.maxBytes} bytes: ${url}`));
          return;
        }
        if (progress && total > 0) {
          const pct = Math.floor((received / total) * 100);
          if (pct > lastPct) {
            progress.report({ message: `${pct}%`, increment: pct - lastPct });
            lastPct = pct;
          }
        }
      });
      res.on("aborted", () => fail(new Error(`Fimod download aborted: ${url}`)));
      res.on("error", fail);
      res.on("end", clearTimeoutHandle);
      res.pipe(file);
      file.on("error", fail);
      file.on("close", () => {
        if (done) return;
        done = true;
        clearTimeoutHandle();
        resolve();
      });
    });

    const clearTimeoutHandle = () => {
      if (timeout) clearTimeout(timeout);
      timeout = undefined;
    };
    const fail = (error: Error) => {
      if (done) return;
      done = true;
      clearTimeoutHandle();
      response?.destroy();
      request.destroy();
      if (file && !file.closed) {
        file.once("close", () => reject(error));
        file.destroy();
      } else {
        reject(error);
      }
    };
    const resetTimeout = () => {
      clearTimeoutHandle();
      timeout = setTimeout(
        () => fail(new Error(`Fimod download timed out after ${limits.timeoutMs} ms: ${url}`)),
        limits.timeoutMs,
      );
      timeout.unref();
    };

    request.on("error", fail);
    resetTimeout();
  });
}

/**
 * Working directory for a binary download, created inside the extension storage.
 *
 * The extracted binary is renamed into `<storage>/bin`. A rename cannot cross
 * filesystems (EXDEV), which happens when the system temporary directory is a
 * separate mount such as tmpfs, so the work directory must share the destination's
 * filesystem.
 */
export async function createDownloadWorkDir(storageDir: string): Promise<string> {
  await fsp.mkdir(storageDir, { recursive: true });
  return await fsp.mkdtemp(path.join(storageDir, "download-"));
}

export async function resolveLatestVersion(): Promise<string> {
  // Try the redirect-based VERSION file (no rate limit, mirrors install.sh)
  const r = await httpGet(`${RELEASES_BASE}/latest/download/VERSION`, configuredHttpOptions());
  if (r.status === 200) {
    const v = r.body.toString("utf-8").trim();
    if (v) {
      return v;
    }
  }
  throw new Error(`Could not resolve latest fimod version (HTTP ${r.status})`);
}

async function sha256File(file: string): Promise<string> {
  const hash = crypto.createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    fs.createReadStream(file)
      .on("data", (d) => hash.update(d))
      .on("end", () => resolve())
      .on("error", reject);
  });
  return hash.digest("hex");
}

async function extractTarGz(archive: string, destDir: string, binName: string): Promise<void> {
  const tar = await import("tar");
  await tar.x({ file: archive, cwd: destDir });
  const extracted = path.join(destDir, binName);
  if (!fs.existsSync(extracted)) {
    throw new Error(`Binary "${binName}" not found in archive`);
  }
}

async function extractZip(archive: string, destDir: string, binName: string): Promise<void> {
  const { default: yauzl } = await import("yauzl");
  return new Promise((resolve, reject) => {
    yauzl.open(archive, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) {
        reject(err ?? new Error("Failed to open zip"));
        return;
      }
      let found = false;
      zip.on("entry", (entry) => {
        if (path.basename(entry.fileName) === binName) {
          found = true;
          zip.openReadStream(entry, (err2, stream) => {
            if (err2 || !stream) {
              reject(err2 ?? new Error("Failed to read zip entry"));
              return;
            }
            const out = fs.createWriteStream(path.join(destDir, binName));
            stream.pipe(out);
            out.on("finish", () => {
              out.close(() => {
                zip.close();
                resolve();
              });
            });
            out.on("error", reject);
          });
        } else {
          zip.readEntry();
        }
      });
      zip.on("end", () => {
        if (!found) {
          reject(new Error(`Binary "${binName}" not found in zip`));
        }
      });
      zip.on("error", reject);
      zip.readEntry();
    });
  });
}

export async function downloadBinary(ctx: vscode.ExtensionContext, version?: string): Promise<string> {
  const target = detectTarget();
  if (!target) {
    throw new Error(
      `Unsupported platform ${process.platform}/${process.arch}. ` +
        `Set "fimod.binaryPath" in settings to a manually-installed binary.`,
    );
  }

  const out = getOutputChannel();

  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: "Fimod: downloading binary", cancellable: false },
    async (progress) => {
      progress.report({ message: "resolving version..." });
      const v = version ?? (await resolveLatestVersion());
      out.appendLine(`[binary] target=${target.triple} version=${v}`);

      const asset = managedAssetName(v, target);
      const url = `${RELEASES_BASE}/download/${v}/${asset}`;
      const sumsName = `fimod-${v}-sha256sums.txt`;
      const sumsUrl = `${RELEASES_BASE}/download/${v}/${sumsName}`;

      const tmpDir = await createDownloadWorkDir(ctx.globalStorageUri.fsPath);
      try {
        const archivePath = path.join(tmpDir, asset);

        progress.report({ message: `verifying ${sumsName}` });
        const sumsRes = await httpGet(sumsUrl, configuredHttpOptions());
        const expected = requireSha256Checksum(sumsRes.status, sumsRes.body.toString("utf-8"), asset, sumsName);

        progress.report({ message: `downloading ${asset}` });
        await downloadToFile(url, archivePath, configuredBinaryDownloadLimits(), progress);

        const actual = await sha256File(archivePath);
        if (actual !== expected) {
          throw new Error(`SHA256 mismatch (expected ${expected}, got ${actual})`);
        }
        out.appendLine(`[binary] sha256 verified`);

        progress.report({ message: "extracting..." });
        const extracted = await extractManagedBinary(archivePath, tmpDir, target);

        const finalDir = path.join(ctx.globalStorageUri.fsPath, "bin");
        await fsp.mkdir(finalDir, { recursive: true });
        const finalPath = path.join(finalDir, target.binName);
        await fsp.rename(extracted, finalPath);
        if (process.platform !== "win32") {
          await fsp.chmod(finalPath, 0o755);
        }

        invalidateFimodVersionGuard();
        await ctx.globalState.update(DOWNLOAD_DECLINED_KEY, undefined);
        out.appendLine(`[binary] installed to ${finalPath}`);
        void promptRegistrySetup();
        return finalPath;
      } finally {
        await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      }
    },
  );
}

async function promptRegistrySetup(): Promise<void> {
  const choice = await vscode.window.showInformationMessage(
    "Fimod binary installed. Set up the example mold registry now?",
    "Setup",
    "Skip",
  );
  if (choice === "Setup") {
    await vscode.commands.executeCommand("fimod.registrySetup");
  }
}

const execFileP = promisify(execFile);

async function isOnPath(): Promise<boolean> {
  try {
    await execFileP("fimod", ["--version"]);
    return true;
  } catch {
    return false;
  }
}

const TWENTY_FOUR_H = 24 * 60 * 60 * 1000;
const LAST_CHECK_KEY = "fimod.binary.lastCheckMs";
const SKIPPED_KEY = "fimod.binary.skippedVersion";

export async function checkForUpdates(ctx: vscode.ExtensionContext): Promise<void> {
  if (!vscode.workspace.getConfiguration("fimod").get<boolean>("binary.autoCheckUpdates", true)) return;

  const configured = vscode.workspace.getConfiguration("fimod").get<string>("binaryPath");
  if (configured) return;
  if (!managedBinaryExists(ctx)) return;

  const lastCheck = ctx.globalState.get<number>(LAST_CHECK_KEY, 0);
  if (Date.now() - lastCheck < TWENTY_FOUR_H) return;

  await ctx.globalState.update(LAST_CHECK_KEY, Date.now());

  try {
    const latestRaw = await resolveLatestVersion();
    const localRaw = await getVersion();
    if (!localRaw) return;

    const parsed = parseFimodVersion(localRaw);
    if (!parsed) return;

    const latest = stripV(latestRaw);
    const local = stripV(parsed);

    if (!isNewerVersion(latest, local)) return;

    const skipped = ctx.globalState.get<string>(SKIPPED_KEY, "");
    if (stripV(skipped) === latest) return;

    const choice = await vscode.window.showInformationMessage(
      `Fimod ${latest} available (you have ${local}). Update?`,
      { modal: false },
      { title: "Update" },
      { title: "Skip this version" },
      { title: "Later" },
    );

    if (!choice || choice.title === "Later") return;

    if (choice.title === "Skip this version") {
      await ctx.globalState.update(SKIPPED_KEY, latestRaw);
      return;
    }

    try {
      await downloadBinary(ctx, latestRaw);
      await refreshVersion();
      void vscode.window.showInformationMessage(`Fimod updated to ${latest}.`);
    } catch (e) {
      void vscode.window.showErrorMessage(`Fimod update failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  } catch {
    getOutputChannel().appendLine("[binary] checkForUpdates: could not resolve latest version (offline?)");
  }
}

export interface EnsureBinaryOptions {
  isOnPath?: () => Promise<boolean>;
}

/**
 * Ensures a fimod binary is available. Returns true if available (configured,
 * managed, or on PATH), false if the user declined or the platform is unsupported.
 *
 * A declined download is remembered, so the prompt does not come back in every
 * window. The status bar keeps signalling the missing binary and offers the
 * download on click. The refusal is forgotten once a binary is found or installed.
 */
export async function ensureBinary(ctx: vscode.ExtensionContext, options: EnsureBinaryOptions = {}): Promise<boolean> {
  const configured = vscode.workspace.getConfiguration("fimod").get<string>("binaryPath");
  let source: "configured" | "managed" | "path" | undefined;
  if (configured) {
    source = "configured";
  } else if (managedBinaryExists(ctx)) {
    source = "managed";
  } else if (await (options.isOnPath ?? isOnPath)()) {
    source = "path";
  }

  if (source) {
    await ctx.globalState.update(DOWNLOAD_DECLINED_KEY, undefined);
    return await ensureMinimumVersion(ctx, source);
  }

  if (ctx.globalState.get<boolean>(DOWNLOAD_DECLINED_KEY, false)) {
    getOutputChannel().appendLine("[binary] fimod not found; download previously declined, not prompting again");
    return false;
  }

  const target = detectTarget();
  const items: vscode.MessageItem[] = target
    ? [{ title: "Download" }, { title: "Configure path" }, { title: "Cancel", isCloseAffordance: true }]
    : [{ title: "Configure path" }, { title: "Cancel", isCloseAffordance: true }];

  const msg = target
    ? "Fimod binary not found. Download the latest release from GitHub?"
    : `Fimod binary not found. No pre-built binary for ${process.platform}/${process.arch} — please install manually and set "fimod.binaryPath".`;

  const choice = await vscode.window.showInformationMessage(msg, { modal: false }, ...items);
  if (!choice || choice.title === "Cancel") {
    await ctx.globalState.update(DOWNLOAD_DECLINED_KEY, true);
    return false;
  }
  if (choice.title === "Configure path") {
    await vscode.commands.executeCommand("workbench.action.openSettings", "fimod.binaryPath");
    return false;
  }

  try {
    await downloadBinary(ctx);
    await refreshVersion();
    return true;
  } catch (e) {
    void vscode.window.showErrorMessage(`Fimod download failed: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

async function ensureMinimumVersion(
  ctx: vscode.ExtensionContext,
  source: "configured" | "managed" | "path",
): Promise<boolean> {
  const raw = await getVersion();
  const version = raw ? parseFimodVersion(raw) : null;
  if (version && isVersionAtLeast(version, MIN_FIMOD_VERSION)) {
    return true;
  }

  const found = version ? `you have ${version}` : "the installed version could not be read";
  if (source === "configured") {
    const choice = await vscode.window.showErrorMessage(
      `Fimod ${MIN_FIMOD_VERSION} or newer is required (${found}). Update the binary configured in "fimod.binaryPath".`,
      "Configure path",
    );
    if (choice === "Configure path") {
      await vscode.commands.executeCommand("workbench.action.openSettings", "fimod.binaryPath");
    }
    return false;
  }

  const target = detectTarget();
  const items: vscode.MessageItem[] = target
    ? [{ title: "Update" }, { title: "Configure path" }, { title: "Cancel", isCloseAffordance: true }]
    : [{ title: "Configure path" }, { title: "Cancel", isCloseAffordance: true }];
  const choice = await vscode.window.showWarningMessage(
    `Fimod ${MIN_FIMOD_VERSION} or newer is required (${found}). Update fimod now?`,
    { modal: true },
    ...items,
  );

  if (!choice || choice.title === "Cancel") {
    return false;
  }
  if (choice.title === "Configure path") {
    await vscode.commands.executeCommand("workbench.action.openSettings", "fimod.binaryPath");
    return false;
  }

  try {
    await downloadBinary(ctx);
    await refreshVersion();
    return true;
  } catch (e) {
    void vscode.window.showErrorMessage(`Fimod update failed: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

export { isNewerVersion, stripV } from "./util.js";
