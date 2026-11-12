import * as vscode from "vscode";
import { getVersion } from "./fimod.js";

let statusBarItem: vscode.StatusBarItem | undefined;
let configurationListener: vscode.Disposable | undefined;
let refreshGeneration = 0;
let lifecycleGeneration = 0;

export async function initStatusBar(ctx: vscode.ExtensionContext): Promise<void> {
  disposeStatusBar();
  lifecycleGeneration++;
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  item.name = "Fimod";
  statusBarItem = item;
  configurationListener = vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration("fimod.binaryPath")) void refreshVersion();
  });
  ctx.subscriptions.push(item, configurationListener);

  await refreshVersion();
}

export function disposeStatusBar(): void {
  lifecycleGeneration++;
  refreshGeneration++;
  const item = statusBarItem;
  const listener = configurationListener;
  statusBarItem = undefined;
  configurationListener = undefined;
  listener?.dispose();
  item?.dispose();
}

export function isStatusBarInitializedForTesting(): boolean {
  return statusBarItem !== undefined;
}

export async function refreshVersion(): Promise<void> {
  const item = statusBarItem;
  if (!item) return;

  const lifecycle = lifecycleGeneration;
  const generation = ++refreshGeneration;
  const version = await getVersion();
  if (generation !== refreshGeneration || lifecycle !== lifecycleGeneration || statusBarItem !== item) return;
  item.command = undefined;
  item.backgroundColor = undefined;
  item.tooltip = undefined;

  if (version) {
    item.hide();
  } else {
    item.text = "$(symbol-misc) fimod: not found";
    item.tooltip = "fimod binary not found. Click to download.";
    item.command = "fimod.downloadBinary";
    item.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
    item.show();
  }
}
