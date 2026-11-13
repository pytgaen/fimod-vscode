import * as path from "node:path";

const LANG_FORMAT_MAP: Record<string, string> = {
  json: "json",
  jsonc: "json",
  yaml: "yaml",
  toml: "toml",
  csv: "csv",
  plaintext: "txt",
};

const EXTENSION_FORMAT_MAP: Record<string, string> = {
  ".json": "json",
  ".ndjson": "ndjson",
  ".jsonl": "ndjson",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".toml": "toml",
  ".csv": "csv",
  ".txt": "txt",
};

const FORMAT_EXTENSION_MAP: Record<string, string> = {
  json: "json",
  "json-compact": "json",
  ndjson: "ndjson",
  yaml: "yaml",
  toml: "toml",
  csv: "csv",
  txt: "txt",
  lines: "txt",
  raw: "txt",
};

const FORMAT_LANGUAGE_CANDIDATES: Record<string, string[]> = {
  json: ["json"],
  "json-compact": ["json"],
  ndjson: ["jsonl", "json"],
  yaml: ["yaml"],
  toml: ["toml"],
  csv: ["csv"],
};

/**
 * VS Code language id for showing output in a fimod format, among the languages
 * installed. Falls back to plain text when no matching language is available.
 */
export function languageForFormat(format: string | undefined, available: readonly string[]): string {
  const candidates = (format && FORMAT_LANGUAGE_CANDIDATES[format]) || [];
  return candidates.find((language) => available.includes(language)) ?? "plaintext";
}

/** Map a file path to a fimod format from its extension. */
export function formatFromPath(fsPath: string | undefined): string | undefined {
  if (!fsPath) return undefined;
  return EXTENSION_FORMAT_MAP[path.extname(fsPath).toLowerCase()];
}

/** File extension to use when saving output produced in a fimod format. */
export function fileExtensionForFormat(format: string | undefined): string {
  return (format && FORMAT_EXTENSION_MAP[format]) || "txt";
}

/** Guess a format from the first meaningful line. Conservative: unknown content stays undefined. */
function sniffFormat(text: string): string | undefined {
  const line = text
    .split(/\r?\n/)
    .map((candidate) => candidate.trim())
    .find((candidate) => candidate && !candidate.startsWith("#"));
  if (!line) return undefined;
  if (/^\[\[?[A-Za-z_][\w.-]*\]\]?$/.test(line)) return "toml";
  if (line.startsWith("{") || line.startsWith("[")) return "json";
  if (line.startsWith("---")) return "yaml";
  if (/^[\w.-]+\s*=/.test(line)) return "toml";
  if (/^(?:-\s|[\w"'][^:]*:(?:\s|$))/.test(line)) return "yaml";
  return undefined;
}

/**
 * Detect the input format of a document.
 *
 * Precedence: an explicit editor language (other than plain text), then the
 * file extension, then plain text, then the content itself.
 */
export function detectFormat(text: string, languageId: string, fsPath?: string): string | undefined {
  const fromLanguage = LANG_FORMAT_MAP[languageId];
  if (fromLanguage && fromLanguage !== "txt") return fromLanguage;
  const fromPath = formatFromPath(fsPath);
  if (fromPath) return fromPath;
  if (fromLanguage) return fromLanguage;
  return sniffFormat(text);
}
