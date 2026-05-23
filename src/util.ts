import * as http from "node:http";
import * as https from "node:https";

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

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export function httpGet(url: string, redirects = 5): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith("https") ? https : http;
    mod
      .get(url, { headers: { "User-Agent": "fimod-vscode" } }, (res) => {
        const status = res.statusCode ?? 0;
        if (REDIRECT_STATUSES.has(status) && res.headers.location && redirects > 0) {
          const next = new URL(res.headers.location, url).toString();
          res.resume();
          httpGet(next, redirects - 1).then(resolve, reject);
          return;
        }
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status, body: Buffer.concat(chunks), headers: res.headers }));
        res.on("error", reject);
      })
      .on("error", reject);
  });
}
