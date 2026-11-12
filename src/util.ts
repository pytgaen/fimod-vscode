import * as http from "node:http";
import * as https from "node:https";
import * as path from "node:path";

export function getBinaryName(): string {
  return process.platform === "win32" ? "fimod.exe" : "fimod";
}

export const MIN_FIMOD_VERSION = "0.7.0";

export function stripV(v: string): string {
  return v.replace(/^v/, "");
}

export function parseFimodVersion(raw: string): string | null {
  const match = /^fimod\s+(\S+)/.exec(raw.trim());
  return match ? stripV(match[1]) : null;
}

function versionParts(v: string): { numbers: [number, number, number]; prerelease: boolean } {
  const clean = stripV(v).split("+", 1)[0];
  const [core, prerelease] = clean.split("-", 2);
  const parts = core.split(".").map((part) => Number.parseInt(part, 10));
  return {
    numbers: [
      Number.isFinite(parts[0]) ? parts[0] : 0,
      Number.isFinite(parts[1]) ? parts[1] : 0,
      Number.isFinite(parts[2]) ? parts[2] : 0,
    ],
    prerelease: prerelease !== undefined,
  };
}

export function compareVersions(a: string, b: string): number {
  const left = versionParts(a);
  const right = versionParts(b);
  for (let i = 0; i < 3; i++) {
    if (left.numbers[i] !== right.numbers[i]) {
      return left.numbers[i] > right.numbers[i] ? 1 : -1;
    }
  }
  if (left.prerelease !== right.prerelease) {
    return left.prerelease ? -1 : 1;
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) > 0;
}

export function isVersionAtLeast(version: string, minimum: string): boolean {
  return compareVersions(version, minimum) >= 0;
}

export interface TTLCache<T> {
  get(key?: string): T | undefined;
  set(data: T, key?: string): void;
  invalidate(): void;
}

export function createTTLCache<T>(ttlMs: number): TTLCache<T> {
  const entries = new Map<string, { data: T; timestamp: number }>();
  return {
    get(key = "") {
      const e = entries.get(key);
      return e && Date.now() - e.timestamp < ttlMs ? e.data : undefined;
    },
    set(data, key = "") {
      entries.set(key, { data, timestamp: Date.now() });
    },
    invalidate() {
      entries.clear();
    },
  };
}

export function safeJsonParse<T>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

export function expandMoldTestsDirPattern(pattern: string, moldFsPath: string, workspaceFolder: string): string {
  const moldDir = path.dirname(moldFsPath);
  const moldName = path.basename(moldFsPath, ".py");
  return pattern
    .replace(/\$\{moldDir\}/g, moldDir)
    .replace(/\$\{moldName\}/g, moldName)
    .replace(/\$\{workspaceFolder\}/g, workspaceFolder);
}

export function qualifyRegistryMoldRef(name: string, registry?: string): string {
  const bareName = name.replace(/^@/, "");
  if (bareName.includes("/")) return `@${bareName}`;
  const bareRegistry = registry?.replace(/^@/, "");
  return bareRegistry ? `@${bareRegistry}/${bareName}` : `@${bareName}`;
}

export function findSha256Checksum(text: string, asset: string): string | undefined {
  let expected: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (!match) continue;
    const fileName = match[2].trim();
    if (fileName !== asset && fileName !== `./${asset}`) continue;
    const checksum = match[1].toLowerCase();
    if (expected && expected !== checksum) return undefined;
    expected = checksum;
  }
  return expected;
}

export function requireSha256Checksum(status: number, text: string, asset: string, source: string): string {
  if (status !== 200) {
    throw new Error(`Checksum file unavailable (HTTP ${status})`);
  }
  const expected = findSha256Checksum(text, asset);
  if (!expected) {
    throw new Error(`SHA256 checksum for "${asset}" not found or ambiguous in ${source}`);
  }
  return expected;
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function getNonce(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let nonce = "";
  for (let i = 0; i < 32; i++) {
    nonce += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return nonce;
}

export interface HttpResponse {
  status: number;
  body: Buffer;
  headers: http.IncomingHttpHeaders;
}

export interface HttpGetOptions {
  redirects?: number;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

export const DEFAULT_HTTP_TIMEOUT_MS = 30_000;
export const DEFAULT_HTTP_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export function httpGet(url: string, options: HttpGetOptions | number = {}): Promise<HttpResponse> {
  const normalized = typeof options === "number" ? { redirects: options } : options;
  const redirects = normalized.redirects ?? 5;
  const timeoutMs = positiveLimit(normalized.timeoutMs, DEFAULT_HTTP_TIMEOUT_MS);
  const maxResponseBytes = positiveLimit(normalized.maxResponseBytes, DEFAULT_HTTP_MAX_RESPONSE_BYTES);
  return new Promise((resolve, reject) => {
    const mod = url.startsWith("https") ? https : http;
    let settled = false;
    let timeout: NodeJS.Timeout | undefined;
    const request = mod.get(url, { headers: { "User-Agent": "fimod-vscode" } }, (res) => {
      resetTimeout();
      const status = res.statusCode ?? 0;
      if (REDIRECT_STATUSES.has(status) && res.headers.location && redirects > 0) {
        const next = new URL(res.headers.location, url).toString();
        settled = true;
        clearTimeoutHandle();
        res.destroy();
        httpGet(next, { ...normalized, redirects: redirects - 1, timeoutMs, maxResponseBytes }).then(resolve, reject);
        return;
      }

      const advertisedLength = Number(res.headers["content-length"] ?? 0);
      if (Number.isFinite(advertisedLength) && advertisedLength > maxResponseBytes) {
        fail(new Error(`HTTP response exceeded ${maxResponseBytes} bytes: ${url}`));
        return;
      }

      let received = 0;
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => {
        resetTimeout();
        received += chunk.length;
        if (received > maxResponseBytes) {
          fail(new Error(`HTTP response exceeded ${maxResponseBytes} bytes: ${url}`));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => {
        if (settled) return;
        settled = true;
        clearTimeoutHandle();
        resolve({ status, body: Buffer.concat(chunks), headers: res.headers });
      });
      res.on("aborted", () => fail(new Error(`HTTP response aborted: ${url}`)));
      res.on("error", fail);
    });

    const clearTimeoutHandle = () => {
      if (timeout) clearTimeout(timeout);
      timeout = undefined;
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeoutHandle();
      request.destroy();
      reject(error);
    };
    const resetTimeout = () => {
      clearTimeoutHandle();
      timeout = setTimeout(() => fail(new Error(`HTTP request timed out after ${timeoutMs} ms: ${url}`)), timeoutMs);
      timeout.unref();
    };

    request.on("error", fail);
    resetTimeout();
  });
}

function positiveLimit(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}
