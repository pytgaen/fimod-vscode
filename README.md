<p align="center">
  <img src="https://raw.githubusercontent.com/pytgaen/fimod-vscode/main/assets/logo-image.jpg" alt="Fimod" width="600">
</p>

# Fimod for VS Code

> ✨ **Early access** — Transform JSON, YAML, TOML and CSV with Python molds directly in VS Code. Install the VSIX from GitHub Releases while Marketplace publishing is pending.

Transform structured data files (JSON, YAML, TOML, CSV) using Python mold scripts — right from your editor.

This extension wraps the [fimod](https://github.com/pytgaen/fimod) CLI, giving you a visual workflow for shaping data without leaving VS Code.

## 📚 Documentation

- [🚀 Usage guide](docs/usage.md) - Shape files from the editor, explorer, or command palette.
- [🧪 Playground guide](docs/playground.md) - Iterate on inputs, molds, inline scripts, and live watch output.
- [🗂️ Molds guide](docs/molds.md) - Work with Registry Molds, Workspace Molds, mold details, and tests.
- [🛠️ Troubleshooting](docs/troubleshooting.md) - Fix binary setup, VSIX install, mold errors, watch refresh, and format issues.

## ✨ Features

### 🧭 Choose The Right Workflow

| Goal                                                   | Use            |
| ------------------------------------------------------ | -------------- |
| Apply one transformation to a file or editor selection | **Shape**      |
| Experiment without modifying the source                | **Playground** |

Mold Detail is for reading documentation and source code. Its **Open in Playground** action starts the same Playground with that mold already selected, rather than exposing a separate Try It workflow.

### ✨ Shape Command

One command to transform any data file: select a mold or type a Python expression, preview the diff, apply.

- **From the editor**: select text (or use the whole file) → `Ctrl+Shift+M` → pick a mold or type an expression → review the diff → **✓ Apply** or **✗ Discard** in its title bar
- **From the explorer**: right-click a file → Fimod → Shape
- **Inline expressions**: type any Python expression directly (e.g. `[x for x in data if x["active"]]`); a failed expression can be reopened and fixed from the error notification
- **Molds**: reusable Python scripts from your registries (`@mold-name`); Shape asks for the arguments a mold declares and remembers the values
- **Indented selections**: a block selected inside a larger file keeps its indentation

### 👁️ Preview & Format Options

The Shape picker ends with two options:

- **Formats**: auto-detect or choose input/output formats
- **Preview**: show a diff before applying

The picker title displays the current state, for example `Fimod: Shape · Formats auto (json -> json) · Preview on`.

### 🕘 Recent History

Your last mold/expression choices appear at the top of the picker, so Enter repeats the last one. History persists across VS Code sessions.

### 🗂️ Registry Molds

Browse all configured mold registries from the activity bar sidebar.

- View sources (local, GitHub, remote) and their molds
- Add or remove sources
- Set default source and reorder priorities
- Build catalog for local sources
- One-click setup for the official registry

### 📁 Workspace Molds

See molds discovered from the current workspace and configured scan paths.

- Open the mold source file directly
- Run a mold on a file
- Run mold tests
- View mold details

### 📖 Mold Detail View

Click any mold in the tree views to open a detail panel:

- Documentation (README fetched from local path or GitHub URL)
- Full source code
- **Open in Playground** with the displayed mold already selected

### 🧪 Playground

A dedicated side panel for iterating on molds with live feedback — ideal when authoring or tuning a mold against real input.

- **Input source**: load from a file, paste from clipboard, or type directly in a scratchpad
- **Mold source**: pick a registry mold (`@name`), a workspace mold file, or type an inline expression
- **Live mode** (on by default): uses `fimod shape --watch` to re-run automatically while you edit the input or a watched local mold file
- **Toolbar**: override input/output format, pass mold args, toggle live, refresh registry cache
- **Output**: copy to clipboard or save to disk; errors show as a red banner while the last valid output stays visible

Triggers:

- Editor or explorer context menu → Fimod → Open Playground
- Registry Molds / Workspace Molds tree → right-click a mold → Open Playground
- Mold Detail → Open in Playground
- Command palette → `Fimod: Open Playground`

Playground is read-only — use **Shape** to apply a transformation back to a file.

## 📦 Installation

The extension is not yet on the VS Code Marketplace. Install the VSIX manually from GitHub Releases:

1. Download `fimod-vscode-X.Y.Z.vsix` from the [latest stable release](https://github.com/pytgaen/fimod-vscode/releases). Use a `-beta.N` or `-rc.N` VSIX only when testing a prerelease.
2. In VS Code, open the Command Palette → **Extensions: Install from VSIX...** → select the downloaded file.

Or via the CLI:

```bash
code --install-extension fimod-vscode-X.Y.Z.vsix
```

## ✅ Requirements

- [fimod](https://github.com/pytgaen/fimod) CLI `0.7.0` or newer installed and available in your `PATH` (or configured via `fimod.binaryPath`)

## 🚀 Usage

| Action                  | Shortcut                                                          |
| ----------------------- | ----------------------------------------------------------------- |
| Shape (editor)          | `Ctrl+Shift+M` (`Cmd+Shift+M` on macOS)                           |
| Shape (explorer)        | Right-click → Fimod → Shape                                       |
| Shape (command palette) | `Fimod: Shape`                                                    |
| Playground              | `Fimod: Open Playground` or right-click → Fimod → Open Playground |

## ⚙️ Extension Settings

| Setting                       | Default                                      | Description                                                                                                                                               |
| ----------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fimod.binaryPath`            | `""`                                         | Path to the fimod binary. If empty, searches `PATH`.                                                                                                      |
| `fimod.shape.preview`         | `true`                                       | Show diff preview before applying transformations.                                                                                                        |
| `fimod.shape.debug`           | `false`                                      | Pass `--debug` to `fimod shape` transformations.                                                                                                          |
| `fimod.shape.formatDetection` | `"auto"`                                     | Format detection mode: `auto` or `manual`.                                                                                                                |
| `fimod.shape.historySize`     | `3`                                          | Number of recent choices shown at the top of the quick pick (0–10).                                                                                       |
| `fimod.registry.autoRefresh`  | `true`                                       | Automatically refresh registry tree on activation.                                                                                                        |
| `fimod.mold.scanPaths`        | `[]`                                         | Additional directories to scan for workspace molds.                                                                                                       |
| `fimod.mold.testsDirPattern`  | `${workspaceFolder}/tests-molds/${moldName}` | Pattern for the directory used by `fimod mold test`. Placeholders: `${workspaceFolder}`, `${moldDir}`, `${moldName}`. Per-mold overrides take precedence. |

## 🧾 Supported Formats

JSON, YAML, TOML, CSV, NDJSON, plain text — anything fimod supports. Format is auto-detected from the file extension or content.

## 📄 License

Apache-2.0
