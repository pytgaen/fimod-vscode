import * as vscode from "vscode";

export function fimodShapeDebugEnabled(): boolean {
  return vscode.workspace.getConfiguration("fimod.shape").get<boolean>("debug", false);
}
