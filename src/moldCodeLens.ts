import * as vscode from "vscode";
import * as path from "node:path";
import { dirExists, resolveTestsDir } from "./commands.js";
import { isMoldContent, type LocalMoldNode } from "./localMoldsTree.js";

const TRANSFORM_LINE_RE = /^def\s+transform\s*\(/;
const DIRECTIVE_LINE_RE = /^#\s*fimod:/;

function codeLensEnabled(): boolean {
  return vscode.workspace.getConfiguration("fimod.mold").get<boolean>("codeLens", true);
}

/** Line that carries the lenses: `def transform(`, else the first `# fimod:` directive. */
function anchorLine(document: vscode.TextDocument): number | undefined {
  let directive: number | undefined;
  for (let line = 0; line < document.lineCount; line++) {
    const text = document.lineAt(line).text;
    if (TRANSFORM_LINE_RE.test(text)) return line;
    if (directive === undefined && DIRECTIVE_LINE_RE.test(text)) directive = line;
  }
  return directive;
}

/**
 * "Open in Playground" and, when the mold has a tests directory, "Run Tests"
 * above `def transform` in mold files, so a mold can be tried from its source.
 */
export function createMoldCodeLensProvider(ctx: vscode.ExtensionContext): vscode.CodeLensProvider & vscode.Disposable {
  const changed = new vscode.EventEmitter<void>();
  const configListener = vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration("fimod.mold")) changed.fire();
  });

  return {
    onDidChangeCodeLenses: changed.event,
    provideCodeLenses(document) {
      if (!codeLensEnabled() || !isMoldContent(document.getText())) return [];
      const line = anchorLine(document);
      if (line === undefined) return [];
      const range = document.lineAt(line).range;
      const lenses = [
        new vscode.CodeLens(range, {
          title: "$(beaker) Open in Playground",
          tooltip: "Try this mold in the Fimod Playground",
          command: "fimod.playground",
          arguments: [document.uri],
        }),
      ];
      if (dirExists(resolveTestsDir(ctx, document.uri))) {
        const node: LocalMoldNode = {
          name: path.basename(document.uri.fsPath, ".py"),
          uri: document.uri,
          relativePath: vscode.workspace.asRelativePath(document.uri, false),
          description: "",
        };
        lenses.push(
          new vscode.CodeLens(range, {
            title: "$(beaker) Run Tests",
            tooltip: "Run fimod mold test against this mold's tests directory",
            command: "fimod.moldTest",
            arguments: [node],
          }),
        );
      }
      return lenses;
    },
    dispose() {
      configListener.dispose();
      changed.dispose();
    },
  };
}
