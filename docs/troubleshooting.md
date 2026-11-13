# 🛠️ Troubleshooting

This page covers the common setup and workflow problems for Fimod for VS Code.

## 🔎 Fimod Binary Not Found

The extension needs the `fimod` CLI. It looks for a managed binary, then a binary on `PATH`, unless `fimod.binaryPath` is set.

Fixes:

- run `Fimod: Download / Update Binary`, or click `fimod: not found` in the status bar; once you cancel the download prompt it is not shown again
- install `fimod` manually and make sure it is on `PATH`
- set an explicit path:

```json
"fimod.binaryPath": "/path/to/fimod"
```

The managed binary is fimod's `fast` build, downloaded from the `fimod-fast-*` release assets. It starts in a few milliseconds, where the UPX-packed standard build takes a few hundred on Linux and Windows; the extension runs fimod for every action, so this keeps the UI responsive. A managed binary installed by an earlier version of the extension switches to the fast build at the next fimod update, or immediately with `Fimod: Download / Update Binary`. A `fimod` found on `PATH` or set with `fimod.binaryPath` is used as is.

## ⬆️ Fimod Version Is Too Old

Fimod for VS Code requires `fimod` `0.7.0` or newer.

Fixes:

- run `Fimod: Download / Update Binary`
- update your manually installed `fimod`
- check the active binary in the VS Code status bar

## 📦 VSIX Install Does Not Work

The extension is distributed through GitHub Releases until Marketplace publishing is ready.

Fixes:

- download `fimod-vscode-X.Y.Z.vsix` from the latest stable release
- use a `-beta.N` or `-rc.N` VSIX only when testing a prerelease
- install from VS Code with **Extensions: Install from VSIX...**
- or install from the command line:

```bash
code --install-extension fimod-vscode-X.Y.Z.vsix
```

## 📁 Workspace Molds Are Missing

Workspace Molds are discovered from the current workspace and configured scan paths.

Fixes:

- open the folder that contains your mold scripts
- refresh the Workspace Molds view
- add scan paths:

```json
"fimod.mold.scanPaths": [
  "molds",
  "../shared-molds"
]
```

## 🚨 A Mold Fails

The extension keeps CLI diagnostics and traceback details when a transformation fails.

Fixes:

- open the same mold in the Playground
- enable `fimod.shape.debug`
- check the input format
- simplify the input to a small failing example
- run the mold test action from Workspace Molds if tests exist

## 🔁 Playground Does Not Refresh

Live mode uses `fimod shape --watch`.

Fixes:

- confirm live mode is enabled
- rerun manually from the toolbar
- save the watched Workspace Mold file
- restart the Playground if the watched mold path changed
- confirm the configured `fimod` binary supports watch mode

## 🧾 Wrong Input Or Output Format

Automatic detection uses the VS Code language id, extension, and content. It can be wrong for pasted data or uncommon file names.

Fixes:

- use the format toggle in `Fimod: Shape`
- set manual format detection:

```json
"fimod.shape.formatDetection": "manual"
```

- use Playground format overrides for experiments

## 🧪 Mold Tests Use The Wrong Directory

The default test directory is:

```json
"fimod.mold.testsDirPattern": "${workspaceFolder}/tests-molds/${moldName}"
```

Fixes:

- update `fimod.mold.testsDirPattern`
- use placeholders such as `${workspaceFolder}`, `${moldDir}`, and `${moldName}`
- set a per-mold override from the Workspace Molds context menu
