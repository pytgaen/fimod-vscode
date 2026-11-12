import * as assert from "node:assert";
import * as os from "node:os";
import * as path from "node:path";
import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { PreviewFileTooLargeError, readUtf8FileBounded } from "../../claymationPreview.js";

suite("bounded Claymation previews", () => {
  test("reads UTF-8 content at the exact byte limit", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "fimod-preview-test-"));
    const filePath = path.join(tempDir, "preview.txt");
    try {
      await writeFile(filePath, "éx");
      assert.strictEqual(await readUtf8FileBounded(filePath, 3), "éx");
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("enforces the limit in bytes rather than characters", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "fimod-preview-test-"));
    const filePath = path.join(tempDir, "preview.txt");
    try {
      await writeFile(filePath, "éé");
      await assert.rejects(
        readUtf8FileBounded(filePath, 3),
        (error: unknown) =>
          error instanceof PreviewFileTooLargeError &&
          error.actualBytes === 4 &&
          error.message.includes("fimod.claymation.maxPreviewBytes"),
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("rejects a large sparse file before allocating its declared size", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "fimod-preview-test-"));
    const filePath = path.join(tempDir, "preview.txt");
    try {
      await writeFile(filePath, "");
      await truncate(filePath, 32 * 1024 * 1024);
      await assert.rejects(
        readUtf8FileBounded(filePath, 1024),
        (error: unknown) => error instanceof PreviewFileTooLargeError && error.actualBytes === 32 * 1024 * 1024,
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test("reads a procfs file whose stat size underreports its content", async function () {
    if (process.platform !== "linux") {
      this.skip();
      return;
    }
    const content = await readUtf8FileBounded("/proc/self/cmdline", 64 * 1024);
    assert.ok(content.length > 0);
  });
});
