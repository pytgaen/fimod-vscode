import { extractErrorSummary, getOutputChannel, runFimod, runFimodQuiet, handleFimodError } from "./fimod.js";
import { configuredHttpOptions } from "./httpSettings.js";
import { createTTLCache, httpGet, safeJsonParse } from "./util.js";

// --- Interfaces ---

export interface RegistrySource {
  name: string;
  kind: string;
  location: string;
  /** Absent until a priority is set with `fimod registry set-priority`. */
  priority?: number;
}

export interface RegistryMold {
  name: string;
  registry: string;
  priority: string;
  description: string;
}

export interface MoldArg {
  name: string;
  description: string;
  /** Declared type (`str`, `int`, `float`, `bool`, `json`); absent for untyped args. */
  type?: string;
  optional?: boolean;
  default?: string;
}

export interface MoldDetail {
  name: string;
  registry?: string;
  description: string;
  sourcePath?: string;
  readmePath?: string;
  args: MoldArg[];
  inputFormat?: string;
  outputFormat?: string;
}

// --- TTL caches ---

const CACHE_TTL = 30_000;
const sourcesCache = createTTLCache<RegistrySource[]>(CACHE_TTL);
const moldsCache = createTTLCache<RegistryMold[]>(CACHE_TTL);

export function invalidateRegistryCache(): void {
  sourcesCache.invalidate();
  moldsCache.invalidate();
}

// --- Registry sources ---

/** Sort sources by priority (lowest first); sources without one keep their order, last. */
export function sortSourcesByPriority(sources: RegistrySource[]): RegistrySource[] {
  const rank = (source: RegistrySource) =>
    typeof source.priority === "number" ? source.priority : Number.POSITIVE_INFINITY;
  return sources.sort((a, b) => rank(a) - rank(b) || 0);
}

export async function listSources(): Promise<RegistrySource[]> {
  const cached = sourcesCache.get();
  if (cached) {
    return cached;
  }

  const result = await runFimodQuiet(["registry", "list", "--output-format", "json"]);
  if (handleFimodError(result, "Failed to list registry sources")) {
    return [];
  }

  const data = safeJsonParse<RegistrySource[]>(result.stdout, []);
  sortSourcesByPriority(data);
  sourcesCache.set(data);
  return data;
}

export async function listMoldsForSource(sourceName: string): Promise<RegistryMold[]> {
  const cached = moldsCache.get(sourceName);
  if (cached) {
    return cached;
  }

  const result = await runFimodQuiet(["mold", "list", "--output-format", "json", sourceName]);
  if (handleFimodError(result, `Failed to list molds for source "${sourceName}"`)) {
    return [];
  }

  const data = safeJsonParse<RegistryMold[]>(result.stdout, []);
  moldsCache.set(data, sourceName);
  return data;
}

// --- Mold detail (JSON) ---

export async function showMold(name: string, registry?: string): Promise<MoldDetail | undefined> {
  const args = ["mold", "show", name];
  if (registry) args.push("--registry", registry);
  args.push("--output-format", "json");
  const result = await runFimodQuiet(args);
  if (handleFimodError(result, `Failed to load mold "${name}"`)) {
    return undefined;
  }

  return parseMoldDetail(result.stdout);
}

/**
 * Metadata of a mold file, read by fimod itself. Failures are only logged: callers
 * fall back to what they can read from the file.
 */
export async function showMoldFile(fsPath: string): Promise<MoldDetail | undefined> {
  return await readMoldMetadata(["--path", fsPath], fsPath);
}

/** Metadata of a registry mold reference such as `@name` or `@registry/name`, without error toasts. */
export async function showMoldRef(ref: string): Promise<MoldDetail | undefined> {
  return await readMoldMetadata([ref], ref);
}

async function readMoldMetadata(target: string[], label: string): Promise<MoldDetail | undefined> {
  const result = await runFimodQuiet(["mold", "show", ...target, "--output-format", "json"]);
  if (result.exitCode !== 0) {
    getOutputChannel().appendLine(`Could not read mold metadata for ${label}: ${extractErrorSummary(result)}`);
    return undefined;
  }
  return parseMoldDetail(result.stdout);
}

function parseMoldArg(raw: any): MoldArg | undefined {
  if (!raw || typeof raw.name !== "string") return undefined;
  return {
    name: raw.name,
    description: typeof raw.description === "string" ? raw.description : "",
    ...(typeof raw.type === "string" ? { type: raw.type } : {}),
    ...(typeof raw.optional === "boolean" ? { optional: raw.optional } : {}),
    ...(raw.default !== undefined && raw.default !== null ? { default: String(raw.default) } : {}),
  };
}

function parseMoldDetail(stdout: string): MoldDetail | undefined {
  const raw = safeJsonParse<any>(stdout, null);
  if (!raw) {
    return undefined;
  }
  return {
    name: raw.name ?? "",
    registry: raw.registry ?? undefined,
    description: raw.description ?? "",
    sourcePath: raw.source_path ?? undefined,
    readmePath: raw.readme_path ?? undefined,
    inputFormat: raw.input_format ?? undefined,
    outputFormat: raw.output_format ?? undefined,
    args: Array.isArray(raw.args)
      ? raw.args.map(parseMoldArg).filter((arg: MoldArg | undefined): arg is MoldArg => arg !== undefined)
      : [],
  };
}

// --- Registry actions ---

export async function addSource(name: string, pathOrUrl: string): Promise<boolean> {
  const result = await runFimod(["registry", "add", name, pathOrUrl]);
  return !handleFimodError(result, "Failed to add source");
}

export async function removeSource(name: string): Promise<boolean> {
  const result = await runFimod(["registry", "remove", name]);
  return !handleFimodError(result, "Failed to remove source");
}

export async function setPriority(name: string, priority: number): Promise<boolean> {
  const result = await runFimod(["registry", "set-priority", name, String(priority)]);
  return !handleFimodError(result, "Failed to set priority");
}

/** `fimod registry build-catalog` only works on local directories: a registered local source or a folder. */
export type CatalogTarget = { registry: string } | { folder: string };

export async function buildCatalog(target: CatalogTarget): Promise<boolean> {
  const args =
    "registry" in target
      ? ["registry", "build-catalog", "--registry", target.registry]
      : ["registry", "build-catalog", target.folder];
  const result = await runFimod(args);
  return !handleFimodError(result, "Failed to build catalog");
}

export async function runSetup(): Promise<boolean> {
  const result = await runFimod(["registry", "setup", "--yes"]);
  return !handleFimodError(result, "Registry setup failed");
}

// --- README fetching ---

export async function fetchReadme(readmePath: string): Promise<string | undefined> {
  if (!readmePath) {
    return undefined;
  }

  // Local file
  if (!readmePath.startsWith("http://") && !readmePath.startsWith("https://")) {
    try {
      const { readFile } = await import("node:fs/promises");
      return await readFile(readmePath, "utf-8");
    } catch {
      return undefined;
    }
  }

  // Remote URL — convert GitHub tree URLs to raw content
  let url = readmePath;
  const ghTreeMatch = url.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/tree\/([^/]+)\/(.+)/);
  if (ghTreeMatch) {
    const [, owner, repo, branch, path] = ghTreeMatch;
    url = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${path}`;
  }

  try {
    const res = await httpGet(url, configuredHttpOptions());
    return res.status === 200 ? res.body.toString("utf-8") : undefined;
  } catch {
    return undefined;
  }
}
