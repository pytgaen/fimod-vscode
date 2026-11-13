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

/** Molds shown in the view. */
const MAX_MOLDS = 500;
/** Python files listed per scanned folder; only these are read to find molds. */
const MAX_FILES = 5000;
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

interface FileList {
  groups: ScanGroup[];
  /** A file limit was reached: some Python files were not searched. */
  truncated: boolean;
}

/** `undefined` until read; `null` for a Python file that is not a mold. */
type Analysis = LocalMoldNode | null;

export class LocalMoldsTreeProvider implements vscode.TreeDataProvider<LocalMoldNode> {
  private _onDidChangeTreeData = new vscode.EventEmitter<LocalMoldNode | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private _onDidChangeLimitMessage = new vscode.EventEmitter<string | undefined>();
  /** Fires with a message when a limit hides molds, `undefined` when none does. */
  readonly onDidChangeLimitMessage = this._onDidChangeLimitMessage.event;
  private _cache: LocalMoldNode[] | undefined;
  private _files: FileList | undefined;
  // Per-file results, so a change re-reads one file instead of the whole workspace.
  private _analysis = new Map<string, Analysis>();
  private _limitMessage: string | undefined;
  private _scanGeneration = 0;

  constructor(private readonly options: LocalMoldsTreeProviderOptions = {}) {}

  /** Full rescan: Refresh, scanPaths or workspace-folder changes. */
  refresh(): void {
    this._scanGeneration += 1;
    this._cache = undefined;
    this._files = undefined;
    this._analysis.clear();
    this._onDidChangeTreeData.fire(undefined);
  }

  /**
   * A Python file changed on disk: only that file is read again. Creations and
   * deletions also list the files again (a cheap search, no file is read).
   */
  fileChanged(uri: vscode.Uri, listChanged: boolean): void {
    this._scanGeneration += 1;
    this._cache = undefined;
    this._analysis.delete(uri.fsPath);
    if (listChanged) this._files = undefined;
  }

  /** Tell the view to ask for its children again, after one or more `fileChanged`. */
  notifyChanged(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  getCachedChildren(): LocalMoldNode[] {
    return this._cache ?? [];
  }

  get limitMessage(): string | undefined {
    return this._limitMessage;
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

    const files = this._files ?? (await listMoldCandidates(folders, scanRoots));

    const analysis = new Map<string, Analysis>();
    const groupResults = await Promise.all(
      files.groups.map(async (group) => {
        const results = await Promise.all(
          group.files.map(async (uri) => {
            const known = this._analysis.get(uri.fsPath);
            const node = known !== undefined ? known : await this.analyze(uri, scanRoots);
            analysis.set(uri.fsPath, node);
            return node;
          }),
        );
        const nodes = results.filter((n): n is LocalMoldNode => n !== null);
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

    this._files = files;
    this._analysis = analysis;
    this._cache = nodes;
    const total = groupResults.reduce((sum, group) => sum + group.length, 0);
    this.setLimitMessage(limitMessage(total, files.truncated));
    return nodes;
  }

  private async analyze(uri: vscode.Uri, scanRoots: ScanRoot[]): Promise<Analysis> {
    let bytes: Uint8Array;
    try {
      bytes = await (this.options.readFile ?? vscode.workspace.fs.readFile)(uri);
    } catch {
      return null;
    }
    const text = new TextDecoder().decode(bytes);
    if (!isMoldContent(text)) return null;

    const rel = relativePathFor(uri, scanRoots);
    const name = uri.path.split("/").pop()!.replace(/\.py$/, "");
    const description = extractDocstring(text) ?? "";
    return { name, uri, relativePath: rel, description };
  }

  private setLimitMessage(message: string | undefined): void {
    if (message === this._limitMessage) return;
    this._limitMessage = message;
    this._onDidChangeLimitMessage.fire(message);
  }
}

async function listMoldCandidates(
  folders: readonly vscode.WorkspaceFolder[] | undefined,
  scanRoots: ScanRoot[],
): Promise<FileList> {
  const groups: ScanGroup[] = [];
  let truncated = false;
  const workspaceFiles =
    folders && folders.length > 0 ? await vscode.workspace.findFiles("**/*.py", EXCLUDE_GLOB, MAX_FILES) : [];
  if (workspaceFiles.length >= MAX_FILES) truncated = true;
  if (workspaceFiles.length > 0) {
    groups.push({ files: workspaceFiles });
  }

  const seen = new Set(workspaceFiles.map((uri) => uri.fsPath));

  for (const root of scanRoots) {
    const scanned = await collectPythonFiles(root.uri, MAX_FILES);
    if (scanned.length >= MAX_FILES) truncated = true;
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
  return { groups, truncated };
}

function limitMessage(moldCount: number, filesTruncated: boolean): string | undefined {
  if (moldCount > MAX_MOLDS) return `Showing the first ${MAX_MOLDS} of ${moldCount} molds.`;
  if (filesTruncated) {
    return `Only the first ${MAX_FILES.toLocaleString("en-US")} Python files per folder were searched: some molds may be missing.`;
  }
  return undefined;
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
  const view = vscode.window.createTreeView("fimod.localMolds", { treeDataProvider: provider });
  ctx.subscriptions.push(
    view,
    provider.onDidChangeLimitMessage((message) => {
      view.message = message;
    }),
  );

  // Python file events update the cache at once; the view is told after a pause (debounced).
  const watcherDisposables: vscode.Disposable[] = [];
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  const debouncedNotify = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => provider.notifyChanged(), 400);
  };
  const onFileEvent = (listChanged: boolean) => (uri: vscode.Uri) => {
    provider.fileChanged(uri, listChanged);
    debouncedNotify();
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
      watcher.onDidCreate(onFileEvent(true), undefined, watcherDisposables);
      watcher.onDidChange(onFileEvent(false), undefined, watcherDisposables);
      watcher.onDidDelete(onFileEvent(true), undefined, watcherDisposables);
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
