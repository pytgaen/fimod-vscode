import type * as vscode from "vscode";
import { FORMATS } from "./format.js";
import { getNonce } from "./util.js";
import { tabEdit } from "./textareaKeys.js";
// @ts-ignore — esbuild loads .css as text
import hljsCss from "highlight.js/styles/vs2015.min.css";

/**
 * Outputs longer than this (in characters) are shown as plain text: highlight.js
 * runs synchronously in the webview and froze the panel for about 30 s on 25 MB.
 */
export const HIGHLIGHT_LIMIT_CHARS = 256 * 1024;

export function buildPlaygroundHtml(
  webview: vscode.Webview,
  hljsUri: vscode.Uri,
  codiconCssUri: vscode.Uri,
  testing = false,
): string {
  const nonce = getNonce();
  const formatOptions = [
    '<option value="">auto</option>',
    ...FORMATS.map((f) => `<option value="${f}">${f}</option>`),
  ].join("");
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' ${webview.cspSource}; font-src ${webview.cspSource}; script-src 'nonce-${nonce}' ${webview.cspSource};">
  <script src="${hljsUri}" nonce="${nonce}"></script>
  <link rel="stylesheet" href="${codiconCssUri}">
  <style>${hljsCss}</style>
  <style>
    html, body { height: 100%; margin: 0; }
    body {
      font-family: var(--vscode-font-family);
      color: var(--vscode-editor-foreground);
      background: var(--vscode-editor-background);
      display: flex;
      flex-direction: column;
      height: 100vh;
    }
    body.vscode-dark, body.vscode-high-contrast { color-scheme: dark; }
    body.vscode-light { color-scheme: light; }
    .toolbar {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 12px;
      flex-wrap: wrap;
      border-bottom: 1px solid var(--vscode-widget-border);
    }
    .toolbar button {
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
      border: 1px solid var(--vscode-widget-border);
      padding: 4px 10px;
      font-size: 0.85em;
      cursor: pointer;
      border-radius: 3px;
    }
    .toolbar button { display: inline-flex; align-items: center; gap: 6px; }
    .toolbar button .codicon { font-size: 14px; }
    .pane-header button .codicon { font-size: 14px; vertical-align: middle; }
    .toolbar button:hover { background: var(--vscode-button-secondaryHoverBackground); }
    .toolbar select {
      min-width: 118px;
      height: 30px;
      background: var(--vscode-dropdown-background);
      color: var(--vscode-dropdown-foreground);
      border: 1px solid var(--vscode-dropdown-border, var(--vscode-widget-border));
      padding: 3px 28px 3px 8px;
      font-size: 0.85em;
      border-radius: 3px;
    }
    .toolbar select:focus {
      outline: 1px solid var(--vscode-focusBorder);
      outline-offset: -1px;
    }
    .toolbar select option {
      background: var(--vscode-dropdown-background);
      color: var(--vscode-dropdown-foreground);
    }
    .toolbar select option:checked {
      background: var(--vscode-list-activeSelectionBackground);
      color: var(--vscode-list-activeSelectionForeground);
    }
    .toolbar button.primary {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }
    .toolbar button.primary:hover { background: var(--vscode-button-hoverBackground); }
    .toolbar button.pulse { animation: pulse 1.5s infinite; border-color: var(--vscode-focusBorder); }
    @keyframes pulse {
      0%, 100% { box-shadow: 0 0 0 0 var(--vscode-focusBorder); }
      50% { box-shadow: 0 0 0 4px transparent; }
    }
    .toolbar label { font-size: 0.85em; color: var(--vscode-descriptionForeground); }
    .toolbar .sep { width: 1px; height: 20px; background: var(--vscode-widget-border); }
    .toolbar .spacer { flex: 1; }
    .args-row {
      padding: 8px 12px;
      border-bottom: 1px solid var(--vscode-widget-border);
    }
    .args-label {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-bottom: 4px;
      font-size: 0.75em;
      text-transform: uppercase;
      color: var(--vscode-descriptionForeground);
    }
    .args-row textarea {
      width: 100%;
      min-height: 40px;
      box-sizing: border-box;
      font-family: var(--vscode-editor-font-family);
      font-size: var(--vscode-editor-font-size);
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border);
      padding: 4px 8px;
      resize: vertical;
    }
    #inlineScript {
      min-height: 72px;
    }
    #inlineScript.active-source {
      border-color: var(--vscode-focusBorder);
    }
    .panes {
      flex: 1;
      display: flex;
      min-height: 0;
    }
    .pane {
      flex: 1;
      display: flex;
      flex-direction: column;
      min-width: 0;
      border-right: 1px solid var(--vscode-widget-border);
    }
    .pane:last-child { border-right: none; }
    .pane-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 4px 8px 4px 12px;
      font-size: 0.75em;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--vscode-descriptionForeground);
      background: var(--vscode-editorWidget-background);
      border-bottom: 1px solid var(--vscode-widget-border);
      min-height: 24px;
    }
    .pane-header .label-source {
      text-transform: none;
      letter-spacing: 0;
      font-style: italic;
      opacity: 0.7;
    }
    .pane-header .spacer { flex: 1; }
    .pane-header button {
      background: transparent;
      color: var(--vscode-foreground);
      border: 1px solid transparent;
      padding: 1px 6px;
      font-size: 1em;
      cursor: pointer;
      border-radius: 3px;
    }
    .pane-header button:hover {
      background: var(--vscode-toolbar-hoverBackground);
      border-color: var(--vscode-widget-border);
    }
    .pane-header button.pulse { animation: pulse 1.5s infinite; border-color: var(--vscode-focusBorder); }
    .pane-header button:disabled { opacity: 0.4; cursor: default; }
    .pane-header button:disabled:hover { background: transparent; border-color: transparent; }
    textarea.scratchpad {
      width: 100%;
      height: 100%;
      box-sizing: border-box;
      border: none;
      outline: none;
      resize: none;
      padding: 12px;
      font-family: var(--vscode-editor-font-family);
      font-size: var(--vscode-editor-font-size);
      background: var(--vscode-editor-background);
      color: var(--vscode-editor-foreground);
    }
    .pane-body {
      flex: 1;
      overflow: auto;
      position: relative;
    }
    pre.code {
      margin: 0;
      padding: 12px;
      font-family: var(--vscode-editor-font-family);
      font-size: var(--vscode-editor-font-size);
      white-space: pre-wrap;
      word-wrap: break-word;
      min-height: 100%;
      box-sizing: border-box;
    }
    pre.code.stale { opacity: 0.4; }
    pre.code.placeholder { color: var(--vscode-descriptionForeground); font-style: italic; }
    .error-banner {
      background: var(--vscode-inputValidation-errorBackground);
      color: var(--vscode-inputValidation-errorForeground, var(--vscode-errorForeground));
      border: 1px solid var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground));
      border-left-width: 4px;
      padding: 8px 12px;
      font-family: var(--vscode-editor-font-family);
      font-size: var(--vscode-editor-font-size);
      white-space: pre-wrap;
      word-wrap: break-word;
    }
    .error-title {
      font-family: var(--vscode-font-family);
      font-weight: 600;
      margin-bottom: 4px;
    }
    .error-summary { margin-bottom: 6px; }
    .error-details {
      margin: 0;
      max-height: 180px;
      overflow: auto;
      padding: 6px 8px;
      border: 1px solid var(--vscode-widget-border);
      background: var(--vscode-textCodeBlock-background, var(--vscode-editor-background));
      color: var(--vscode-editor-foreground);
    }
    .error-banner.hidden { display: none; }
    .output-notice {
      padding: 4px 12px;
      font-size: 0.85em;
      color: var(--vscode-descriptionForeground);
      border-bottom: 1px solid var(--vscode-widget-border);
    }
    .output-notice.hidden { display: none; }
    details.messages {
      padding: 4px 12px;
      font-size: 0.85em;
      border-bottom: 1px solid var(--vscode-widget-border);
    }
    details.messages.hidden { display: none; }
    details.messages summary { cursor: pointer; color: var(--vscode-descriptionForeground); }
    details.messages pre {
      margin: 4px 0 0;
      max-height: 160px;
      overflow: auto;
      font-family: var(--vscode-editor-font-family);
      font-size: var(--vscode-editor-font-size);
      white-space: pre-wrap;
    }
    .error-details.hidden { display: none; }
    .status {
      padding: 4px 12px;
      font-size: 0.8em;
      color: var(--vscode-descriptionForeground);
      border-top: 1px solid var(--vscode-widget-border);
      background: var(--vscode-statusBar-background);
      min-height: 20px;
    }
    .args-row.hidden { display: none; }
  </style>
</head>
<body>
  <div class="toolbar">
    <button id="pickMold"><i class="codicon codicon-beaker"></i><span id="moldLabel">Pick mold…</span></button>
    <span class="sep"></span>
    <label>in</label>
    <select id="inputFormat">${formatOptions}</select>
    <label>out</label>
    <select id="outputFormat">${formatOptions}</select>
    <span class="sep"></span>
    <label><input type="checkbox" id="live" checked> Live</label>
    <label><input type="checkbox" id="debug"> Debug</label>
    <button id="run" class="primary" title="Run (Ctrl+Enter)"><i class="codicon codicon-play"></i>Run</button>
    <button id="refresh" title="Reload mold from registry / clear caches"><i class="codicon codicon-refresh"></i></button>
  </div>
  <div class="args-row hidden" id="inlineRow">
    <div class="args-label">Inline script (-e)</div>
    <textarea id="inlineScript" placeholder="data or def transform(data, **_): return data — Ctrl+Enter to run" spellcheck="false"></textarea>
  </div>
  <div class="args-row" id="argsRow">
    <div class="args-label">Mold args</div>
    <textarea id="moldArgs" placeholder="Mold args: key=value, one per line (leave empty if none)"></textarea>
  </div>
  <div class="panes">
    <div class="pane">
      <div class="pane-header">
        <span>Input</span>
        <span class="label-source" id="inputSource">scratchpad</span>
        <span class="spacer"></span>
        <button id="pasteInput" title="Paste from clipboard"><i class="codicon codicon-clippy"></i></button>
        <button id="loadInput" title="Load from file…"><i class="codicon codicon-folder-opened"></i></button>
        <button id="clearInput" title="Clear"><i class="codicon codicon-close"></i></button>
      </div>
      <div class="pane-body"><textarea class="scratchpad" id="input" placeholder="Type, paste, or load your input here…" spellcheck="false"></textarea></div>
    </div>
    <div class="pane">
      <div class="pane-header">
        <span>Output</span>
        <span class="spacer"></span>
        <button id="openOutput" title="Open in editor (search, fold, select)" disabled><i class="codicon codicon-go-to-file"></i></button>
        <button id="copyOutput" title="Copy to clipboard" disabled><i class="codicon codicon-copy"></i></button>
        <button id="saveOutput" title="Save to file…" disabled><i class="codicon codicon-save"></i></button>
      </div>
      <div class="pane-body">
        <div class="error-banner hidden" id="errorBanner" role="alert">
          <div class="error-title">Transform failed</div>
          <div class="error-summary" id="errorSummary"></div>
          <pre class="error-details hidden" id="errorDetails"></pre>
        </div>
        <div class="output-notice hidden" id="outputNotice" role="status"></div>
        <details class="messages hidden" id="messages"><summary id="messagesSummary">Messages</summary><pre id="messagesText"></pre></details>
        <pre class="code placeholder" id="output">No output yet.</pre>
      </div>
    </div>
  </div>
  <div class="status" id="status">Idle.</div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const $ = (id) => document.getElementById(id);
    const HIGHLIGHT_LIMIT = ${HIGHLIGHT_LIMIT_CHARS};
    const testing = ${testing};

    // Test mode only: report what the panel actually shows.
    function reportRendered(field) {
      if (!testing) return;
      const notice = $('outputNotice');
      vscode.postMessage({
        type: 'testRendered',
        rendered: {
          output: $('output').textContent,
          highlighted: Boolean($('output').querySelector('code')),
          notice: notice.classList.contains('hidden') ? '' : notice.textContent,
          messages: $('messages').classList.contains('hidden') ? [] : $('messagesText').textContent.split('\\n'),
          field,
        },
      });
    }

    // Messages the mold wrote on stderr during a successful run (msg_*, debug output).
    function showMessages(lines) {
      const list = Array.isArray(lines) ? lines : [];
      $('messages').classList.toggle('hidden', list.length === 0);
      $('messagesSummary').textContent = 'Messages (' + list.length + ')';
      $('messagesText').textContent = list.join('\\n');
    }

    function formatSize(chars) {
      return chars >= 1048576 ? (chars / 1048576).toFixed(1) + ' MB' : Math.round(chars / 1024) + ' KB';
    }

    function highlight(el, text, format) {
      el.classList.remove('placeholder');
      const notice = $('outputNotice');
      const lang = format && hljs.getLanguage(format) ? format : null;
      if (lang && text.length > HIGHLIGHT_LIMIT) {
        el.textContent = text;
        notice.textContent = 'Large output (' + formatSize(text.length) + '): syntax highlighting off.';
        notice.classList.remove('hidden');
      } else {
        notice.classList.add('hidden');
        if (lang) {
          el.innerHTML = '<code>' + hljs.highlight(text, { language: lang }).value + '</code>';
        } else {
          el.textContent = text;
        }
      }
      reportRendered();
    }

    $('pickMold').addEventListener('click', () => vscode.postMessage({ type: 'pickMold' }));
    $('pasteInput').addEventListener('click', () => vscode.postMessage({ type: 'pasteInput' }));
    $('loadInput').addEventListener('click', () => vscode.postMessage({ type: 'pickInput' }));
    $('clearInput').addEventListener('click', () => vscode.postMessage({ type: 'clearInput' }));
    $('openOutput').addEventListener('click', () => vscode.postMessage({ type: 'openOutput' }));
    $('copyOutput').addEventListener('click', () => vscode.postMessage({ type: 'copyOutput' }));
    $('saveOutput').addEventListener('click', () => vscode.postMessage({ type: 'saveOutput' }));
    $('inputFormat').addEventListener('change', (e) => vscode.postMessage({ type: 'setInputFormat', value: e.target.value }));
    $('outputFormat').addEventListener('change', (e) => vscode.postMessage({ type: 'setOutputFormat', value: e.target.value }));
    $('live').addEventListener('change', (e) => vscode.postMessage({ type: 'toggleLive', value: e.target.checked }));
    $('debug').addEventListener('change', (e) => vscode.postMessage({ type: 'toggleDebug', value: e.target.checked }));
    $('run').addEventListener('click', () => vscode.postMessage({ type: 'run' }));
    $('refresh').addEventListener('click', () => vscode.postMessage({ type: 'refresh' }));

    // Edits are sent after a short pause; pending ones can be flushed at once (Ctrl+Enter).
    const pendingEdits = new Map();
    function debounceEdit(id, type) {
      $(id).addEventListener('input', (e) => {
        const value = e.target.value;
        clearTimeout(pendingEdits.get(id)?.timer);
        const send = () => {
          pendingEdits.delete(id);
          vscode.postMessage({ type, value });
        };
        pendingEdits.set(id, { timer: setTimeout(send, 250), send });
      });
    }
    function flushEdits() {
      for (const pending of [...pendingEdits.values()]) {
        clearTimeout(pending.timer);
        pending.send();
      }
    }
    debounceEdit('moldArgs', 'setArgs');
    debounceEdit('inlineScript', 'setInlineScript');
    debounceEdit('input', 'editInput');

    // Editor-like keys: Tab / Shift+Tab indent, Ctrl+Enter runs. Escape then Tab
    // leaves the field, so the keyboard is never trapped.
    const tabEdit = ${tabEdit.toString()};
    let escapeArmed = false;
    function editorKeys(id, withTab) {
      const el = $(id);
      el.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          flushEdits();
          vscode.postMessage({ type: 'run' });
          return;
        }
        if (e.key === 'Escape') {
          escapeArmed = true;
          return;
        }
        if (withTab && e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          if (escapeArmed) {
            escapeArmed = false;
            return;
          }
          e.preventDefault();
          const edit = tabEdit(el.value, el.selectionStart, el.selectionEnd, e.shiftKey);
          if (!edit) return;
          el.setSelectionRange(edit.start, edit.end);
          // insertText keeps the change in the textarea's undo history.
          if (!document.execCommand('insertText', false, edit.text)) {
            el.setRangeText(edit.text, edit.start, edit.end);
            el.dispatchEvent(new Event('input'));
          }
          el.setSelectionRange(edit.selectionStart, edit.selectionEnd);
          return;
        }
        escapeArmed = false;
      });
    }
    editorKeys('inlineScript', true);
    editorKeys('input', true);
    editorKeys('moldArgs', false);

    function setOutputActionsEnabled(enabled) {
      $('openOutput').disabled = !enabled;
      $('copyOutput').disabled = !enabled;
      $('saveOutput').disabled = !enabled;
    }

    function showTransformError(msg) {
      const summary = msg.summary || msg.message || 'Fimod returned an error.';
      const details = msg.details || msg.message || '';
      $('errorSummary').textContent = summary;
      if (details && details.trim() && details.trim() !== summary.trim()) {
        $('errorDetails').textContent = details;
        $('errorDetails').classList.remove('hidden');
      } else {
        $('errorDetails').textContent = '';
        $('errorDetails').classList.add('hidden');
      }
      $('errorBanner').classList.remove('hidden');
    }

    function changedStatusText(kind) {
      if (kind === 'mold') return 'Mold changed. Run to refresh.';
      if (kind === 'script') return 'Inline script changed. Run to refresh.';
      if (kind === 'options') return 'Options changed. Run to refresh.';
      return 'Input changed. Run to refresh.';
    }

    window.addEventListener('message', (event) => {
      const msg = event.data;
      switch (msg.type) {
        case 'testPing':
          reportRendered();
          break;
        case 'testKey': {
          // Test mode only: type into a field, press a key, report the field.
          if (!testing) break;
          const el = $(msg.target);
          el.focus();
          if (msg.value !== undefined) {
            el.value = msg.value;
            el.setSelectionRange(msg.selectionStart, msg.selectionEnd);
            el.dispatchEvent(new Event('input'));
          }
          el.dispatchEvent(
            new KeyboardEvent('keydown', { key: msg.key, shiftKey: Boolean(msg.shiftKey), ctrlKey: Boolean(msg.ctrlKey), bubbles: true, cancelable: true }),
          );
          reportRendered({ value: el.value, selectionStart: el.selectionStart, selectionEnd: el.selectionEnd });
          break;
        }
        case 'state': {
          $('moldLabel').textContent = msg.mold ? msg.mold.displayName : (msg.inlineMode ? 'Inline script' : 'Pick mold…');
          $('pickMold').classList.toggle('pulse', !msg.mold && !msg.inlineMode);
          {
            const label = msg.inputSourceLabel ?? 'scratchpad';
            $('inputSource').textContent = msg.inputIsEdited ? label + ' (edited)' : label;
          }
          // A field the user just edited is left out of the message (it would be a copy of itself).
          if ('inputText' in msg && document.activeElement !== $('input')) {
            $('input').value = msg.inputText ?? '';
          }
          const empty = msg.inputEmpty;
          $('pasteInput').classList.toggle('pulse', empty);
          $('loadInput').classList.toggle('pulse', empty);
          $('inputFormat').value = msg.inputFormatOverride ?? '';
          $('outputFormat').value = msg.outputFormatOverride ?? '';
          $('live').checked = msg.live;
          $('debug').checked = msg.debug;
          $('inlineRow').classList.toggle('hidden', !msg.inlineMode);
          $('run').classList.toggle('pulse', Boolean(msg.pendingChange) && !msg.live);
          if (msg.pendingChange && !msg.live) {
            $('status').classList.remove('running');
            $('status').textContent = changedStatusText(msg.pendingChange);
          }
          if ('inlineScript' in msg && document.activeElement !== $('inlineScript')) {
            $('inlineScript').value = msg.inlineScript ?? '';
          }
          $('inlineScript').classList.toggle('active-source', Boolean(msg.inlineMode));
          if (document.activeElement !== $('moldArgs')) {
            $('moldArgs').value = msg.moldArgs ?? '';
          }
          break;
        }
        case 'running':
          $('run').classList.remove('pulse');
          $('status').textContent = 'Running...';
          $('status').classList.add('running');
          break;
        case 'result': {
          $('run').classList.remove('pulse');
          $('errorBanner').classList.add('hidden');
          $('output').classList.remove('stale');
          showMessages(msg.messages);
          highlight($('output'), msg.output, msg.format);
          setOutputActionsEnabled(true);
          $('status').classList.remove('running');
          $('status').textContent = '✓ ' + msg.elapsed + 'ms';
          break;
        }
        case 'error': {
          $('run').classList.remove('pulse');
          // The error banner already shows stderr in full.
          showMessages([]);
          showTransformError(msg);
          if (msg.lastOutput) {
            highlight($('output'), msg.lastOutput.text, msg.lastOutput.format);
            $('output').classList.add('stale');
            setOutputActionsEnabled(true);
          } else {
            $('output').textContent = '(no previous output)';
            $('output').classList.add('placeholder');
            $('output').classList.remove('stale');
            setOutputActionsEnabled(false);
          }
          $('status').classList.remove('running');
          $('status').textContent = msg.elapsed != null ? 'Transform failed in ' + msg.elapsed + 'ms' : 'Transform failed';
          break;
        }
        case 'sourceChanged':
          $('status').classList.remove('running');
          $('status').textContent = msg.text;
          $('run').classList.add('pulse');
          if (!$('output').classList.contains('placeholder')) {
            $('output').classList.add('stale');
          }
          break;
        case 'status':
          $('run').classList.remove('pulse');
          $('errorBanner').classList.add('hidden');
          if (msg.stale && !$('output').classList.contains('placeholder')) {
            $('output').classList.add('stale');
          }
          $('status').classList.remove('running');
          $('status').textContent = msg.text;
          break;
      }
    });
  </script>
</body>
</html>`;
}
