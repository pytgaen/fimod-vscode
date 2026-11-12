import { open } from "node:fs/promises";

export class PreviewFileTooLargeError extends Error {
  constructor(
    readonly filePath: string,
    readonly maxBytes: number,
    readonly actualBytes?: number,
  ) {
    const size = actualBytes === undefined ? `more than ${maxBytes} bytes` : `${actualBytes} bytes`;
    super(
      `Preview not loaded: ${filePath} contains ${size}. ` +
        `The fimod.claymation.maxPreviewBytes limit is ${maxBytes} bytes.`,
    );
    this.name = "PreviewFileTooLargeError";
  }
}

export async function readUtf8FileBounded(filePath: string, maxBytes: number): Promise<string> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new RangeError(`maxBytes must be a positive safe integer, received ${maxBytes}.`);
  }

  const file = await open(filePath, "r");
  try {
    const stats = await file.stat();
    if (stats.size > maxBytes) throw new PreviewFileTooLargeError(filePath, maxBytes, stats.size);

    const buffer = Buffer.allocUnsafe(maxBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, null);
      if (bytesRead === 0) return buffer.subarray(0, offset).toString("utf8");
      offset += bytesRead;
    }
    throw new PreviewFileTooLargeError(filePath, maxBytes);
  } finally {
    await file.close();
  }
}
