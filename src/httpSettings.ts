import * as vscode from "vscode";
import { DEFAULT_HTTP_MAX_RESPONSE_BYTES, DEFAULT_HTTP_TIMEOUT_MS, type HttpGetOptions } from "./util.js";

export const DEFAULT_BINARY_MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024;
const MIN_HTTP_TIMEOUT_MS = 1_000;
const MAX_HTTP_TIMEOUT_MS = 600_000;
const MIN_HTTP_RESPONSE_BYTES = 64 * 1024;
const MAX_HTTP_RESPONSE_BYTES = 256 * 1024 * 1024;
const MIN_BINARY_DOWNLOAD_BYTES = 1024 * 1024;
const MAX_BINARY_DOWNLOAD_BYTES = 2 * 1024 * 1024 * 1024;

export interface BinaryDownloadLimits {
  timeoutMs: number;
  maxBytes: number;
}

export function configuredHttpOptions(): HttpGetOptions {
  const config = vscode.workspace.getConfiguration("fimod");
  return {
    timeoutMs: configuredLimit(
      config.get<number>("http.timeoutMs"),
      DEFAULT_HTTP_TIMEOUT_MS,
      MIN_HTTP_TIMEOUT_MS,
      MAX_HTTP_TIMEOUT_MS,
    ),
    maxResponseBytes: configuredLimit(
      config.get<number>("http.maxResponseBytes"),
      DEFAULT_HTTP_MAX_RESPONSE_BYTES,
      MIN_HTTP_RESPONSE_BYTES,
      MAX_HTTP_RESPONSE_BYTES,
    ),
  };
}

export function configuredBinaryDownloadLimits(): BinaryDownloadLimits {
  const config = vscode.workspace.getConfiguration("fimod");
  return {
    timeoutMs: configuredLimit(
      config.get<number>("http.timeoutMs"),
      DEFAULT_HTTP_TIMEOUT_MS,
      MIN_HTTP_TIMEOUT_MS,
      MAX_HTTP_TIMEOUT_MS,
    ),
    maxBytes: configuredLimit(
      config.get<number>("binary.maxDownloadBytes"),
      DEFAULT_BINARY_MAX_DOWNLOAD_BYTES,
      MIN_BINARY_DOWNLOAD_BYTES,
      MAX_BINARY_DOWNLOAD_BYTES,
    ),
  };
}

function configuredLimit(value: number | undefined, fallback: number, minimum: number, maximum: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.floor(value)));
}
