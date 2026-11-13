import * as assert from "assert";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import * as vscode from "vscode";
import * as tar from "tar";
import {
  createDownloadWorkDir,
  detectTarget,
  ensureBinary,
  downloadToFile,
  extractManagedBinary,
  managedAssetName,
} from "../../binary.js";
import { configuredBinaryDownloadLimits, configuredHttpOptions } from "../../httpSettings.js";

async function withHttpServer(handler: http.RequestListener, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

suite("bounded binary downloads", () => {
  test("reads the contributed limits from VS Code configuration", async () => {
    const config = vscode.workspace.getConfiguration("fimod");
    const keys = ["http.timeoutMs", "http.maxResponseBytes", "binary.maxDownloadBytes"] as const;
    const previous = keys.map((key) => config.inspect<number>(key)?.workspaceValue);
    try {
      await config.update(keys[0], 1_234, vscode.ConfigurationTarget.Workspace);
      await config.update(keys[1], 70_000, vscode.ConfigurationTarget.Workspace);
      await config.update(keys[2], 2_000_000, vscode.ConfigurationTarget.Workspace);
      assert.deepStrictEqual(configuredHttpOptions(), { timeoutMs: 1_234, maxResponseBytes: 70_000 });
      assert.deepStrictEqual(configuredBinaryDownloadLimits(), { timeoutMs: 1_234, maxBytes: 2_000_000 });
    } finally {
      for (const [index, key] of keys.entries()) {
        await config.update(key, previous[index], vscode.ConfigurationTarget.Workspace);
      }
    }
  });

  test("follows redirects and atomically installs a complete download", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "fimod-http-test-"));
    const destination = path.join(tempDir, "archive.bin");
    try {
      await withHttpServer(
        (request, response) => {
          if (request.url === "/redirect") {
            response.writeHead(302, { location: "/archive" });
            response.end();
            return;
          }
          response.writeHead(200, { "content-length": "7" });
          response.end("archive");
        },
        async (baseUrl) => {
          await downloadToFile(`${baseUrl}/redirect`, destination, { timeoutMs: 1_000, maxBytes: 32 });
        },
      );
      assert.strictEqual(await readFile(destination, "utf8"), "archive");
      assert.strictEqual(await exists(`${destination}.part`), false);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("portably replaces an existing complete download", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "fimod-http-test-"));
    const destination = path.join(tempDir, "archive.bin");
    try {
      await writeFile(destination, "previous");
      await withHttpServer(
        (_request, response) => {
          response.writeHead(200, { "content-length": "7" });
          response.end("archive");
        },
        async (baseUrl) => {
          await downloadToFile(baseUrl, destination, { timeoutMs: 1_000, maxBytes: 32 });
        },
      );
      assert.strictEqual(await readFile(destination, "utf8"), "archive");
      assert.deepStrictEqual(await readdir(tempDir), ["archive.bin"]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("removes a partial download when the streamed size exceeds the limit", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "fimod-http-test-"));
    const destination = path.join(tempDir, "archive.bin");
    try {
      await withHttpServer(
        (_request, response) => {
          response.writeHead(200);
          response.write("12345");
          response.end("67890");
        },
        async (baseUrl) => {
          await assert.rejects(
            downloadToFile(baseUrl, destination, { timeoutMs: 1_000, maxBytes: 8 }),
            /Fimod download exceeded 8 bytes/,
          );
        },
      );
      assert.strictEqual(await exists(destination), false);
      assert.strictEqual(await exists(`${destination}.part`), false);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("removes a partial download after the inactivity timeout", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "fimod-http-test-"));
    const destination = path.join(tempDir, "archive.bin");
    try {
      await withHttpServer(
        (_request, response) => {
          response.writeHead(200);
          response.write("partial");
        },
        async (baseUrl) => {
          await assert.rejects(
            downloadToFile(baseUrl, destination, { timeoutMs: 30, maxBytes: 32 }),
            /Fimod download timed out after 30 ms/,
          );
        },
      );
      assert.strictEqual(await exists(destination), false);
      assert.strictEqual(await exists(`${destination}.part`), false);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

suite("binary download work directory", () => {
  test("is created inside the storage directory so the final rename stays on one filesystem", async () => {
    const storageRoot = await mkdtemp(path.join(os.tmpdir(), "fimod-storage-"));
    const storageDir = path.join(storageRoot, "not-yet-created");
    try {
      const workDir = await createDownloadWorkDir(storageDir);
      assert.strictEqual(path.dirname(workDir), storageDir);
      assert.ok(await exists(workDir));
    } finally {
      await rm(storageRoot, { recursive: true, force: true });
    }
  });
});

suite("managed fast build", () => {
  test("targets the fast release assets on every supported platform", () => {
    const cases: [string, string, string, string][] = [
      ["linux", "x64", "fimod-fast-v0.13.0-x86_64-unknown-linux-musl.tar.gz", "fimod-fast"],
      ["linux", "arm64", "fimod-fast-v0.13.0-aarch64-unknown-linux-musl.tar.gz", "fimod-fast"],
      ["darwin", "arm64", "fimod-fast-v0.13.0-aarch64-apple-darwin.tar.gz", "fimod-fast"],
      ["win32", "x64", "fimod-fast-v0.13.0-x86_64-pc-windows-msvc.zip", "fimod-fast.exe"],
    ];
    for (const [platform, arch, asset, archiveBinName] of cases) {
      const target = detectTarget(platform, arch);
      assert.ok(target, `${platform}/${arch} should be supported`);
      assert.strictEqual(managedAssetName("v0.13.0", target), asset);
      assert.strictEqual(target.archiveBinName, archiveBinName);
      assert.strictEqual(target.binName, platform === "win32" ? "fimod.exe" : "fimod");
    }
    assert.strictEqual(detectTarget("darwin", "x64"), null);
  });

  test("extracts the fast binary from a release tarball", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "fimod-fast-extract-"));
    try {
      const sourceDir = path.join(tempDir, "src");
      const outDir = path.join(tempDir, "out");
      await mkdir(sourceDir);
      await mkdir(outDir);
      await writeFile(path.join(sourceDir, "fimod-fast"), "binary");
      const archive = path.join(tempDir, "fimod-fast-v0.13.0-x86_64-unknown-linux-musl.tar.gz");
      await tar.c({ gzip: true, file: archive, cwd: sourceDir }, ["fimod-fast"]);

      const target = detectTarget("linux", "x64");
      assert.ok(target);
      const extracted = await extractManagedBinary(archive, outDir, target);
      assert.strictEqual(extracted, path.join(outDir, "fimod-fast"));
      assert.strictEqual(await readFile(extracted, "utf8"), "binary");
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

suite("declined binary download", () => {
  function memoryMemento(initial: Record<string, unknown> = {}): vscode.Memento {
    const values = new Map<string, unknown>(Object.entries(initial));
    return {
      keys: () => [...values.keys()],
      get: <T>(key: string, defaultValue?: T) => (values.has(key) ? (values.get(key) as T) : defaultValue),
      update: async (key: string, value: unknown) => {
        if (value === undefined) values.delete(key);
        else values.set(key, value);
      },
    } as vscode.Memento;
  }

  async function withContext(declined: boolean, run: (ctx: vscode.ExtensionContext) => Promise<void>): Promise<void> {
    const storage = await mkdtemp(path.join(os.tmpdir(), "fimod-declined-"));
    const ctx = {
      globalState: memoryMemento(declined ? { "fimod.binary.downloadDeclined": true } : {}),
      globalStorageUri: vscode.Uri.file(storage),
    } as unknown as vscode.ExtensionContext;
    try {
      await run(ctx);
    } finally {
      await rm(storage, { recursive: true, force: true });
    }
  }

  test("does not prompt again once the download was declined", async () => {
    const config = vscode.workspace.getConfiguration("fimod");
    const previous = config.inspect<string>("binaryPath")?.workspaceValue;
    await config.update("binaryPath", "", vscode.ConfigurationTarget.Workspace);
    try {
      await withContext(true, async (ctx) => {
        // A prompt would never resolve in a test, so a timely result proves there was none.
        const result = await Promise.race([
          ensureBinary(ctx, { isOnPath: async () => false }),
          new Promise<string>((resolve) => setTimeout(() => resolve("prompted"), 3_000)),
        ]);
        assert.strictEqual(result, false);
      });
    } finally {
      await config.update("binaryPath", previous, vscode.ConfigurationTarget.Workspace);
    }
  });

  test("forgets the refusal once a binary is available", async () => {
    await withContext(true, async (ctx) => {
      assert.strictEqual(await ensureBinary(ctx), true);
      assert.strictEqual(ctx.globalState.get("fimod.binary.downloadDeclined"), undefined);
    });
  });
});
