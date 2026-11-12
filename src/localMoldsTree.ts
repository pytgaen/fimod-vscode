import * as vscode from "vscode";
import * as os from "node:os";
import * as path from "node:path";

// --- Mold detection patterns ---

const TRANSFORM_RE = /^def\s+transform\s*\(/m;
const DIRECTIVE_RE = /^#\s*fimod:/m;

// Extract module-level docstring (triple-quoted string at top of file, after optional comments/blank lines)
const DOCSTRING_RE = /^(?:\s*#[^\n]*\n|\s*\n)*(?:"""([\s\S]*?)"""|'''([\s\S]*?)''')/;

export function isMoldContent(text: string): boolean {
  return TRANSFORM_RE.test(text) || DIRECTIVE_RE.test(text);
}

export function extractDocstring(text: string): string | undefined {
  const m = DOCSTRING_RE.exec(text);
  if (!m) return undefined;
  const raw = (m[1] ?? m[2]).trim();
  // Return first line only
  const firstLine = raw.split("\n")[0].trim();
  return firstLine || undefined;
}

// --- Tree node ---

export interface LocalMoldNode {
  name: string;
  uri: vscode.Uri;
  relativePath: string;
  description: string;
}

interface ScanRoot {
  uri: vscode.Uri;
  label: string;
}

interface ScanGroup {
  files: vscode.Uri[];
}

interface LocalMoldsTreeProviderOptions {
  readFile?: (uri: vscode.Uri) => Promise<Uint8Array>;
}

const MAX_MOLDS = 500;
const EXCLUDE_GLOB = "{**/node_modules/**,**/.venv/**,**/__pycache__/**,**/.git/**}";
const EXCLUDED_DIRS = new Set(["node_modules", ".venv", "__pycache__", ".git"]);

function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!!rel && !rel.startsWith("..") && !path.isAbsolute(rel));
}

function expandHome(input: string): string {
  if (input === "~") {
    return os.homedir();
  }
  if (input.startsWith("~/") || input.startsWith("~" + path.sep)) {
    return path.join(os.homedir(), input.slice(2));
  }
  return input;
}

function scanRootLabel(fsPath: string): string {
  return path.basename(fsPath) || fsPath;
}

function configuredScanRoots(): ScanRoot[] {
  const configured = vscode.workspace.getConfiguration("fimod.mold").get<string[]>("scanPaths", []);
  const folders = vscode.workspace.workspaceFolders ?? [];
  const roots: ScanRoot[] = [];
  const seen = new Set<string>();

  for (const raw of configured) {
    const value = raw.trim();
    if (!value) {
      continue;
    }

    const candidates: string[] = [];
    if (value.includes("${workspaceFolder}")) {
      for (const folder of folders) {
        candidates.push(value.replace(/\$\{workspaceFolder\}/g, folder.uri.fsPath));
      }
    } else {
      const expanded = expandHome(value);
      if (path.isAbsolute(expanded)) {
        candidates.push(expanded);
      } else {
        for (const folder of folders) {
          candidates.push(path.join(folder.uri.fsPath, expanded));
        }
      }
    }

    for (const candidate of candidates) {
      const normalized = path.resolve(candidate);
      if (seen.has(normalized)) {
        continue;
      }
      seen.add(normalized);
      roots.push({ uri: vscode.Uri.file(normalized), label: scanRootLabel(normalized) });
    }
  }

  return roots;
}

async function collectPythonFiles(root: vscode.Uri, limit: number): Promise<vscode.Uri[]> {
  const out: vscode.Uri[] = [];

  async function walk(dir: vscode.Uri): Promise<void> {
    if (out.length >= limit) {
      return;
    }

    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(dir);
    } catch {
      return;
    }

    for (const [name, type] of entries) {
      if (out.length >= limit) {
        return;
      }
      const uri = vscode.Uri.joinPath(dir, name);
      if ((type & vscode.FileType.Directory) !== 0) {
        if (!EXCLUDED_DIRS.has(name)) {
          await walk(uri);
        }
      } else if ((type & vscode.FileType.File) !== 0 && name.endsWith(".py")) {
        out.push(uri);
      }
    }
  }

  await walk(root);
  return out;
}

function relativePathFor(uri: vscode.Uri, scanRoots: ScanRoot[]): string {
  const wsFolder = vscode.workspace.getWorkspaceFolder(uri);
  if (wsFolder) {
    return vscode.workspace.asRelativePath(uri, false);
  }

  const root = scanRoots.find((candidate) => isInside(candidate.uri.fsPath, uri.fsPath));
  if (root) {
    const rel = path.relative(root.uri.fsPath, uri.fsPath).split(path.sep).join("/");
    return rel ? `${root.label}/${rel}` : path.basename(uri.fsPath);
  }

  return uri.fsPath;
}

// --- Tree data provider ---

export class LocalMoldsTreeProvider implements vscode.TreeDataProvider<LocalMoldNode> {
  private _onDidChangeTreeData = new vscode.EventEmitter<LocalMoldNode | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private _cache: LocalMoldNode[] | undefined;
  private _scanGeneration = 0;

  constructor(private readonly options: LocalMoldsTreeProviderOptions = {}) {}

  refresh(): void {
    this._scanGeneration += 1;
    this._cache = undefined;
    this._onDidChangeTreeData.fire(undefined);
  }

  getCachedChildren(): LocalMoldNode[] {
    return this._cache ?? [];
  }

  getTreeItem(node: LocalMoldNode): vscode.TreeItem {
    const item = new vscode.TreeItem(node.relativePath, vscode.TreeItemCollapsibleState.None);
    item.description = node.description || undefined;
    item.tooltip = localMoldTooltip(node);
    item.contextValue = "localMold";
    item.iconPath = new vscode.ThemeIcon("file-code");
    item.resourceUri = node.uri;
    item.command = {
      command: "fimod.moldShowDetail",
      title: "Open Mold Detail",
      arguments: [{ name: node.name, localPath: node.uri.fsPath }],
    };
    return item;
  }

  async getChildren(): Promise<LocalMoldNode[]> {
    if (this._cache) return this._cache;

    const scanGeneration = this._scanGeneration;

    const folders = vscode.workspace.workspaceFolders;
    const scanRoots = configuredScanRoots();
    if ((!folders || folders.length === 0) && scanRoots.length === 0) return [];

    const groups: ScanGroup[] = [];
    const workspaceFiles =
      folders && folders.length > 0 ? await vscode.workspace.findFiles("**/*.py", EXCLUDE_GLOB, MAX_MOLDS) : [];
    if (workspaceFiles.length > 0) {
      groups.push({ files: workspaceFiles });
    }

    const seen = new Set(workspaceFiles.map((uri) => uri.fsPath));

    for (const root of scanRoots) {
      const scanned = await collectPythonFiles(root.uri, MAX_MOLDS);
      const rootFiles: vscode.Uri[] = [];
      for (const uri of scanned) {
        if (!seen.has(uri.fsPath)) {
          seen.add(uri.fsPath);
          rootFiles.push(uri);
        }
      }
      if (rootFiles.length > 0) {
        groups.push({ files: rootFiles });
      }
    }

    const groupResults = await Promise.all(
      groups.map(async (group) => {
        const results = await Promise.all(
          group.files.map(async (uri) => {
            let bytes: Uint8Array;
            try {
              bytes = await (this.options.readFile ?? vscode.workspace.fs.readFile)(uri);
            } catch {
              return undefined;
            }
            const text = new TextDecoder().decode(bytes);
            if (!isMoldContent(text)) return undefined;

            const rel = relativePathFor(uri, scanRoots);
            const name = uri.path.split("/").pop()!.replace(/\.py$/, "");
            const description = extractDocstring(text) ?? "";

            return { name, uri, relativePath: rel, description } as LocalMoldNode;
          }),
        );
        const nodes = results.filter((n): n is LocalMoldNode => n !== undefined);
        nodes.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
        return nodes;
      }),
    );

    const nodes: LocalMoldNode[] = [];
    for (let index = 0; nodes.length < MAX_MOLDS; index += 1) {
      let added = false;
      for (const group of groupResults) {
        const node = group[index];
        if (node) {
          nodes.push(node);
          added = true;
          if (nodes.length >= MAX_MOLDS) {
            break;
          }
        }
      }
      if (!added) {
        break;
      }
    }

    if (scanGeneration !== this._scanGeneration) {
      return this._cache ?? [];
    }

    this._cache = nodes;
    return nodes;
  }
}

function localMoldTooltip(node: LocalMoldNode): vscode.MarkdownString {
  const md = new vscode.MarkdownString(undefined, true);
  md.appendMarkdown("**");
  md.appendText(node.relativePath);
  md.appendMarkdown("**");
  if (node.description) {
    md.appendMarkdown("\n\n");
    md.appendText(node.description);
  }
  md.appendMarkdown("\n\n**File:** ");
  md.appendText(node.uri.fsPath);
  return md;
}

// --- Factory ---

export function createLocalMoldsTree(ctx: vscode.ExtensionContext): LocalMoldsTreeProvider {
  const provider = new LocalMoldsTreeProvider();
  ctx.subscriptions.push(vscode.window.registerTreeDataProvider("fimod.localMolds", provider));

  // Auto-refresh when Python files change in the workspace (debounced)
  const watcherDisposables: vscode.Disposable[] = [];
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  const debouncedRefresh = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => provider.refresh(), 400);
  };
  const rebuildWatchers = () => {
    while (watcherDisposables.length > 0) {
      watcherDisposables.pop()?.dispose();
    }
    const watchers = [
      vscode.workspace.createFileSystemWatcher("**/*.py"),
      ...configuredScanRoots().map((root) =>
        vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root.uri.fsPath, "**/*.py")),
      ),
    ];
    for (const watcher of watchers) {
      watcher.onDidCreate(debouncedRefresh, undefined, watcherDisposables);
      watcher.onDidChange(debouncedRefresh, undefined, watcherDisposables);
      watcher.onDidDelete(debouncedRefresh, undefined, watcherDisposables);
      watcherDisposables.push(watcher);
    }
  };
  rebuildWatchers();
  ctx.subscriptions.push({
    dispose: () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = undefined;
      watcherDisposables.splice(0).forEach((disposable) => disposable.dispose());
    },
  });
  ctx.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("fimod.mold.scanPaths")) {
        rebuildWatchers();
        provider.refresh();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      rebuildWatchers();
      provider.refresh();
    }),
  );

  return provider;
}
