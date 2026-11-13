import * as vscode from "vscode";
import * as path from "node:path";
import type { RegistrySource } from "./registry.js";

/** A source name suggested from its location: the folder name, or the repository name of a URL. */
export function defaultSourceName(location: string): string {
  let candidate = "";
  const trimmed = location.trim().replace(/[/\\]+$/, "");
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? safeUrl(trimmed)
    : /^(github\.com|gitlab\.com)\//i.test(trimmed)
      ? safeUrl(`https://${trimmed}`)
      : undefined;
  if (url) {
    const segments = url.pathname.split("/").filter(Boolean);
    // github.com/<owner>/<repo>/tree/<ref>/<dir>: the repository names the source.
    const isForge = /(^|\.)(github|gitlab)\.com$/i.test(url.hostname);
    const segment = (isForge ? segments[1] : segments[segments.length - 1]) ?? segments[0];
    candidate = segment ? safeDecode(segment) : url.hostname;
  } else {
    candidate = path.basename(trimmed);
  }
  return candidate
    .replace(/\.git$/i, "")
    .replace(/[^A-Za-z0-9_.-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function safeUrl(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

/** Names end up in `@source/mold` references: no spaces, slashes or `@`. */
export function validateSourceName(name: string, existing: readonly string[]): string | undefined {
  const value = name.trim();
  if (!value) return "Enter a name.";
  if (/[\s/\\@]/.test(value)) return "Use a name without spaces, slashes or @.";
  if (existing.includes(value)) return `A source named "${value}" already exists.`;
  return undefined;
}

export function validatePriority(value: string): string | undefined {
  return /^\d+$/.test(value.trim()) ? undefined : "Enter a whole number (0 = highest priority).";
}

type FolderDialog = (options: vscode.OpenDialogOptions) => Thenable<vscode.Uri[] | undefined>;
let folderDialog: FolderDialog = (options) => vscode.window.showOpenDialog(options);

/** Replaces the native folder dialog, which integration tests cannot drive. */
export function setRegistryFolderDialogForTesting(dialog: FolderDialog | undefined): void {
  folderDialog = dialog ?? ((options) => vscode.window.showOpenDialog(options));
}

interface LocationChoice extends vscode.QuickPickItem {
  location: "folder" | "url";
}

/** Ask where the new source lives: a local folder (folder picker) or a URL. */
async function askSourceLocation(): Promise<string | undefined> {
  const items: LocationChoice[] = [
    { label: "$(folder) Local folder…", description: "A directory of molds on this machine", location: "folder" },
    {
      label: "$(github) GitHub / GitLab / URL",
      description: "github.com/owner/repo, gitlab.com/…, https://…",
      location: "url",
    },
  ];
  const choice = await vscode.window.showQuickPick(items, {
    title: "Add Registry Source",
    placeHolder: "Where are the molds?",
    ignoreFocusOut: true,
  });
  if (!choice) return undefined;
  if (choice.location === "folder") {
    const picked = await folderDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
      openLabel: "Use as registry source",
      title: "Add Registry Source",
    });
    return picked?.[0]?.fsPath;
  }
  const url = await vscode.window.showInputBox({
    title: "Add Registry Source",
    prompt: "Repository or catalog URL",
    placeHolder: "github.com/owner/repo or https://…",
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim() ? undefined : "Enter a URL."),
  });
  return url?.trim() || undefined;
}

/** Location then name (prefilled from the location); undefined when cancelled. */
export async function askNewSource(
  existing: readonly RegistrySource[],
): Promise<{ name: string; location: string } | undefined> {
  const location = await askSourceLocation();
  if (!location) return undefined;
  const names = existing.map((source) => source.name);
  const suggested = defaultSourceName(location);
  const name = await vscode.window.showInputBox({
    title: "Add Registry Source",
    prompt: `Name for ${location}`,
    value: suggested,
    ignoreFocusOut: true,
    validateInput: (value) => validateSourceName(value, names),
  });
  if (name === undefined) return undefined;
  return { name: name.trim(), location };
}

/** New priority for a source, prefilled with its current one; undefined when cancelled. */
export async function askPriority(source: RegistrySource): Promise<number | undefined> {
  const input = await vscode.window.showInputBox({
    title: `Priority of "${source.name}"`,
    prompt: "0 = highest priority.",
    value: source.priority != null ? String(source.priority) : "",
    placeHolder: "0",
    ignoreFocusOut: true,
    validateInput: validatePriority,
  });
  if (input === undefined) return undefined;
  return parseInt(input.trim(), 10);
}

interface CatalogChoice extends vscode.QuickPickItem {
  registry?: string;
}

/** From the palette: one of the local sources, or any folder. */
export async function askCatalogTarget(
  sources: readonly RegistrySource[],
): Promise<{ registry: string } | { folder: string } | undefined> {
  const items: CatalogChoice[] = [
    ...sources
      .filter((source) => source.kind === "local")
      .map((source) => ({ label: source.name, description: source.location, registry: source.name })),
    { label: "$(folder) Other folder…", description: "A molds directory that is not registered" },
  ];
  const choice = await vscode.window.showQuickPick(items, {
    title: "Build Catalog",
    placeHolder: "Which local molds directory? (catalogs are built for local sources only)",
    ignoreFocusOut: true,
  });
  if (!choice) return undefined;
  if (choice.registry) return { registry: choice.registry };
  const picked = await folderDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
    openLabel: "Build catalog here",
    title: "Build Catalog",
  });
  return picked?.[0] ? { folder: picked[0].fsPath } : undefined;
}
