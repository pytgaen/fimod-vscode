import * as vscode from "vscode";
import * as path from "node:path";
import { readFile } from "node:fs/promises";
import MarkdownIt from "markdown-it";

import { hljs } from "./hljsSetup.js";
import { showMold, showMoldFile, fetchReadme, type MoldArg, type MoldDetail } from "./registry.js";
import { extractDocstring } from "./localMoldsTree.js";
import { openPlayground, type PlaygroundMoldRef } from "./playgroundPanel.js";
import { escapeHtml, getNonce, qualifyRegistryMoldRef } from "./util.js";

// @ts-ignore — esbuild loads .css as text
import hljsCss from "highlight.js/styles/vs2015.min.css";

const md = new MarkdownIt({
  highlight(str, lang) {
    if (lang && hljs.getLanguage(lang)) {
      return hljs.highlight(str, { language: lang }).value;
    }
    return "";
  },
});

interface OpenPlaygroundMessage {
  type: "openPlayground";
}

type WebviewMessage = OpenPlaygroundMessage;

export interface MoldDetailTestingApi {
  getHtml(): string | undefined;
  openInPlayground(): Promise<void>;
  blockNextLocalLoad(fsPath: string): { reached: Promise<void>; release(): void };
  dispose(): void;
}

interface MoldDetailLoadBlocker {
  fsPath: string;
  markReached(): void;
  released: Promise<void>;
}

let currentPanel: vscode.WebviewPanel | undefined;
let messageListener: vscode.Disposable | undefined;
let openCurrentInPlayground: (() => Promise<void>) | undefined;
let loadGeneration = 0;
let nextLoadBlocker: MoldDetailLoadBlocker | undefined;

export async function showMoldDetailView(moldRef: {
  name: string;
  registry?: string;
  localPath?: string;
}): Promise<void> {
  const generation = ++loadGeneration;
  let detail: MoldDetail;
  let localSource: string | undefined;

  if (moldRef.localPath) {
    const blocker = nextLoadBlocker;
    if (blocker?.fsPath === moldRef.localPath) {
      nextLoadBlocker = undefined;
      blocker.markReached();
      await blocker.released;
      if (generation !== loadGeneration) return;
    }
    try {
      localSource = await readFile(moldRef.localPath, "utf-8");
    } catch {
      if (generation !== loadGeneration) return;
      vscode.window.showErrorMessage(`Cannot read mold file "${moldRef.localPath}".`);
      return;
    }
    if (generation !== loadGeneration) return;
    const metadata = await showMoldFile(moldRef.localPath);
    if (generation !== loadGeneration) return;
    detail = {
      name: moldRef.name,
      description: metadata?.description || extractDocstring(localSource) || "",
      sourcePath: moldRef.localPath,
      args: metadata?.args ?? [],
      inputFormat: metadata?.inputFormat,
      outputFormat: metadata?.outputFormat,
    };
  } else {
    const resolved = await showMold(moldRef.name, moldRef.registry);
    if (generation !== loadGeneration) return;
    if (!resolved) {
      vscode.window.showErrorMessage(`Could not load details for mold "${moldRef.name}".`);
      return;
    }
    detail = resolved;
  }

  const [sourceCode, readme] = await Promise.all([
    localSource ?? (detail.sourcePath ? readFile(detail.sourcePath, "utf-8").catch(() => undefined) : undefined),
    detail.readmePath ? fetchReadme(detail.readmePath) : undefined,
  ]);
  if (generation !== loadGeneration) return;

  if (currentPanel) {
    currentPanel.reveal(vscode.ViewColumn.Beside);
  } else {
    currentPanel = vscode.window.createWebviewPanel(
      "fimod.moldDetail",
      `Mold: ${detail.name}`,
      vscode.ViewColumn.Beside,
      { enableScripts: true, localResourceRoots: [vscode.Uri.file(path.join(__dirname))] },
    );
    currentPanel.onDidDispose(() => {
      loadGeneration++;
      currentPanel = undefined;
      messageListener?.dispose();
      messageListener = undefined;
      openCurrentInPlayground = undefined;
    });
  }

  currentPanel.title = `Mold: ${detail.name}`;
  const codiconCssUri = currentPanel.webview.asWebviewUri(vscode.Uri.file(path.join(__dirname, "codicon.css")));
  currentPanel.webview.html = buildHtml(detail, sourceCode, readme, currentPanel.webview, codiconCssUri);

  const registry = moldRef.registry ?? detail.registry;
  const playgroundMoldRef: PlaygroundMoldRef = {
    kind: "mold",
    cliArg: moldRef.localPath ?? qualifyRegistryMoldRef(detail.name, registry),
    displayName: detail.name,
    ...(moldRef.localPath ? { fsPath: moldRef.localPath } : {}),
  };
  openCurrentInPlayground = () => openPlayground({ moldRef: playgroundMoldRef, preserveFocus: false });

  messageListener?.dispose();
  messageListener = currentPanel.webview.onDidReceiveMessage(async (msg: WebviewMessage) => {
    if (msg.type !== "openPlayground" || !openCurrentInPlayground) return;
    try {
      await openCurrentInPlayground();
    } catch (error) {
      vscode.window.showErrorMessage(
        `Cannot open Playground: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  });
}

export function createMoldDetailTestingApi(): MoldDetailTestingApi {
  return {
    getHtml: () => currentPanel?.webview.html,
    openInPlayground: async () => {
      if (!openCurrentInPlayground) throw new Error("No Mold Detail view is open.");
      await openCurrentInPlayground();
    },
    blockNextLocalLoad: (fsPath) => {
      if (nextLoadBlocker) throw new Error("A Mold Detail load is already blocked.");
      let markReached!: () => void;
      let release!: () => void;
      const reached = new Promise<void>((resolve) => {
        markReached = resolve;
      });
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const blocker = { fsPath, markReached, released };
      nextLoadBlocker = blocker;
      return {
        reached,
        release: () => {
          if (nextLoadBlocker === blocker) nextLoadBlocker = undefined;
          release();
        },
      };
    },
    dispose: () => currentPanel?.dispose(),
  };
}

function argRowHtml(arg: MoldArg): string {
  // Untyped args carry no type or requirement information.
  const type = arg.type ? `${arg.type}${arg.optional ? ", optional" : ""}` : "";
  const defaultValue = arg.default !== undefined ? `<code>${escapeHtml(arg.default)}</code>` : "";
  return `<tr><td><code>${escapeHtml(arg.name)}</code></td><td>${escapeHtml(type)}</td><td>${defaultValue}</td><td>${escapeHtml(arg.description)}</td></tr>`;
}

function buildHtml(
  detail: MoldDetail,
  sourceCode: string | undefined,
  readme: string | undefined,
  webview: vscode.Webview,
  codiconCssUri: vscode.Uri,
): string {
  const nonce = getNonce();
  const escapedName = escapeHtml(detail.name);
  const registryBadge = detail.registry ? ` <span class="badge">${escapeHtml(detail.registry)}</span>` : "";

  let argsHtml = "";
  if (detail.args.length > 0) {
    argsHtml = `<h2>Arguments</h2><table class="args-table">
      <tr><th>Name</th><th>Type</th><th>Default</th><th>Description</th></tr>
      ${detail.args.map(argRowHtml).join("")}
    </table>`;
  }

  let formatInfo = "";
  if (detail.inputFormat || detail.outputFormat) {
    const parts: string[] = [];
    if (detail.inputFormat) parts.push(`Input: <code>${escapeHtml(detail.inputFormat)}</code>`);
    if (detail.outputFormat) parts.push(`Output: <code>${escapeHtml(detail.outputFormat)}</code>`);
    formatInfo = `<p class="format-info">${parts.join(" · ")}</p>`;
  }

  const docHtml = readme
    ? `<div class="readme">${md.render(readme)}</div>`
    : detail.description
      ? `<div class="readme">${md.render(detail.description)}</div>`
      : `<p class="muted">No documentation available.</p>`;

  let sourceTab = "";
  let sourcePanel = "";
  if (sourceCode) {
    const highlighted = hljs.highlight(sourceCode, { language: "python" }).value;
    sourceTab = `<button class="tab" id="tab-button-source" data-tab="source" role="tab" aria-controls="tab-source" aria-selected="false" tabindex="-1"><i class="codicon codicon-file-code"></i><span>Source</span></button>`;
    sourcePanel = `<div class="tab-panel" id="tab-source" role="tabpanel" aria-labelledby="tab-button-source" hidden><pre class="source-code"><code>${highlighted}</code></pre></div>`;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' ${webview.cspSource}; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${codiconCssUri}">
  <style>${hljsCss}</style>
  <style>
    body {
      font-family: var(--vscode-font-family);
      color: var(--vscode-editor-foreground);
      background: var(--vscode-editor-background);
      padding: 16px;
      line-height: 1.5;
    }
    body.vscode-dark, body.vscode-high-contrast { color-scheme: dark; }
    body.vscode-light { color-scheme: light; }
    .heading-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
    }
    h1 { font-size: 1.4em; margin: 0; }
    h2 {
      font-size: 1.1em;
      margin-top: 24px;
      border-bottom: 1px solid var(--vscode-widget-border);
      padding-bottom: 4px;
    }
    .badge {
      font-size: 0.75em;
      padding: 2px 8px;
      border-radius: 10px;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
      vertical-align: middle;
    }
    .primary-action {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      border: 1px solid transparent;
      border-radius: 3px;
      color: var(--vscode-button-foreground);
      background: var(--vscode-button-background);
      cursor: pointer;
      font: inherit;
    }
    .primary-action:hover { background: var(--vscode-button-hoverBackground); }
    .primary-action:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
    .format-info { color: var(--vscode-descriptionForeground); font-size: 0.9em; }
    .muted { color: var(--vscode-descriptionForeground); font-style: italic; }
    pre.source-code {
      background: var(--vscode-textBlockQuote-background);
      padding: 12px;
      border-radius: 4px;
      overflow-x: auto;
      white-space: pre-wrap;
      word-wrap: break-word;
      font-family: var(--vscode-editor-font-family);
      font-size: var(--vscode-editor-font-size);
    }
    .args-table { border-collapse: collapse; width: 100%; }
    .args-table th, .args-table td {
      text-align: left;
      padding: 4px 12px;
      border-bottom: 1px solid var(--vscode-widget-border);
    }
    .args-table th { font-weight: 600; }
    .tabs {
      display: flex;
      border-bottom: 1px solid var(--vscode-widget-border);
      margin-top: 16px;
    }
    .tab {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 8px 16px;
      background: none;
      border: none;
      border-bottom: 2px solid transparent;
      color: var(--vscode-descriptionForeground);
      cursor: pointer;
      font: inherit;
    }
    .tab:hover { color: var(--vscode-editor-foreground); }
    .tab:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -2px; }
    .tab.active {
      color: var(--vscode-editor-foreground);
      border-bottom-color: var(--vscode-focusBorder);
    }
    .tab-panel { display: none; padding-top: 12px; }
    .tab-panel.active { display: block; }
  </style>
</head>
<body>
  <div class="heading-row">
    <h1>${escapedName}${registryBadge}</h1>
    <button class="primary-action" id="openPlayground" type="button">
      <i class="codicon codicon-beaker"></i>
      <span>Open in Playground</span>
    </button>
  </div>
  ${formatInfo}
  ${argsHtml}
  <div class="tabs" role="tablist" aria-label="Mold details">
    <button class="tab active" id="tab-button-doc" data-tab="doc" role="tab" aria-controls="tab-doc" aria-selected="true" tabindex="0"><i class="codicon codicon-book"></i><span>Documentation</span></button>
    ${sourceTab}
  </div>
  <div class="tab-panel active" id="tab-doc" role="tabpanel" aria-labelledby="tab-button-doc">${docHtml}</div>
  ${sourcePanel}

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const tabs = Array.from(document.querySelectorAll('.tab'));
    function selectTab(button) {
      tabs.forEach((tab) => {
        const selected = tab === button;
        tab.classList.toggle('active', selected);
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
        const panel = document.getElementById('tab-' + tab.dataset.tab);
        panel.classList.toggle('active', selected);
        panel.hidden = !selected;
      });
    }
    tabs.forEach((button, index) => {
      button.addEventListener('click', () => selectTab(button));
      button.addEventListener('keydown', (event) => {
        let nextIndex;
        if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
        if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
        if (event.key === 'Home') nextIndex = 0;
        if (event.key === 'End') nextIndex = tabs.length - 1;
        if (nextIndex === undefined) return;
        event.preventDefault();
        selectTab(tabs[nextIndex]);
        tabs[nextIndex].focus();
      });
    });
    document.getElementById('openPlayground').addEventListener('click', () => {
      vscode.postMessage({ type: 'openPlayground' });
    });
  </script>
</body>
</html>`;
}
