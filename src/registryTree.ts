import * as vscode from "vscode";
import { RegistrySource, RegistryMold, listSources, listMoldsForSource } from "./registry.js";

// --- Tree node types ---

export type RegistryNode =
  { kind: "source"; source: RegistrySource } | { kind: "mold"; mold: RegistryMold; sourceName: string };

// --- Tree data provider ---

export class RegistryTreeProvider implements vscode.TreeDataProvider<RegistryNode> {
  private _onDidChangeTreeData = new vscode.EventEmitter<RegistryNode | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  getTreeItem(node: RegistryNode): vscode.TreeItem {
    if (node.kind === "source") {
      return sourceTreeItem(node.source);
    }
    return moldTreeItem(node.mold, node.sourceName);
  }

  async getChildren(node?: RegistryNode): Promise<RegistryNode[]> {
    if (!node) {
      const sources = await listSources();
      return sources.map((source) => ({ kind: "source" as const, source }));
    }
    if (node.kind === "source") {
      const molds = await listMoldsForSource(node.source.name);
      return molds.map((mold) => ({ kind: "mold" as const, mold, sourceName: node.source.name }));
    }
    return [];
  }
}

function sourceTreeItem(source: RegistrySource): vscode.TreeItem {
  const item = new vscode.TreeItem(source.name, vscode.TreeItemCollapsibleState.Collapsed);
  const parts = [source.kind];
  if (source.priority != null) {
    parts.push(`priority ${source.priority}`);
  }
  item.description = parts.join(" · ");
  item.tooltip = sourceTooltip(source);
  // Build Catalog is only offered on local sources (fimod rejects it on remote ones).
  item.contextValue = source.kind === "local" ? "registrySource.local" : "registrySource";
  item.iconPath = sourceIcon(source);
  return item;
}

function moldTreeItem(mold: RegistryMold, sourceName: string): vscode.TreeItem {
  const displayName = mold.name.startsWith("@") ? mold.name : `@${mold.name}`;
  const item = new vscode.TreeItem(displayName, vscode.TreeItemCollapsibleState.None);
  item.description = mold.description || sourceName;
  item.tooltip = moldTooltip(mold, sourceName);
  item.contextValue = "registryMold";
  item.iconPath = new vscode.ThemeIcon("symbol-method");
  item.command = {
    command: "fimod.moldShowDetail",
    title: "Show Mold Detail",
    arguments: [{ name: mold.name, registry: mold.registry }],
  };
  return item;
}

function sourceIcon(source: RegistrySource): vscode.ThemeIcon {
  const kind = source.kind.toLowerCase();
  if (kind.includes("git")) return new vscode.ThemeIcon("repo");
  if (kind.includes("http") || kind.includes("url")) return new vscode.ThemeIcon("globe");
  if (kind.includes("local") || kind.includes("path")) return new vscode.ThemeIcon("folder-library");
  return new vscode.ThemeIcon("database");
}

function sourceTooltip(source: RegistrySource): vscode.MarkdownString {
  const md = new vscode.MarkdownString(undefined, true);
  md.appendMarkdown("**");
  md.appendText(source.name);
  md.appendMarkdown("**");
  md.appendMarkdown("\n\n**Kind:** ");
  md.appendText(source.kind);
  md.appendMarkdown("\n\n**Priority:** ");
  md.appendText(source.priority != null ? String(source.priority) : "not set");
  md.appendMarkdown("\n\n**Location:** ");
  md.appendText(source.location);
  return md;
}

function moldTooltip(mold: RegistryMold, sourceName: string): vscode.MarkdownString {
  const displayName = mold.name.startsWith("@") ? mold.name : `@${mold.name}`;
  const md = new vscode.MarkdownString(undefined, true);
  md.appendMarkdown("**");
  md.appendText(displayName);
  md.appendMarkdown("**");
  if (mold.description) {
    md.appendMarkdown("\n\n");
    md.appendText(mold.description);
  }
  md.appendMarkdown("\n\n**Source:** ");
  md.appendText(sourceName);
  if (mold.priority) {
    md.appendMarkdown("\n\n**Priority:** ");
    md.appendText(String(mold.priority));
  }
  return md;
}

// --- Factory ---

export function createRegistryTree(ctx: vscode.ExtensionContext): RegistryTreeProvider {
  const provider = new RegistryTreeProvider();
  ctx.subscriptions.push(vscode.window.registerTreeDataProvider("fimod.registryExplorer", provider));
  return provider;
}
