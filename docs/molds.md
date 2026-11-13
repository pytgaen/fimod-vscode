# 🗂️ Molds Guide

Molds are Python scripts that transform structured data. Fimod for VS Code exposes them in two sidebar views: Registry Molds and Workspace Molds.

## 🗂️ Registry Molds

Registry Molds come from configured fimod registries. Use this view to browse shared molds and manage registry sources.

Available actions include:

- refresh registry data
- add a registry source: pick a local folder or enter a GitHub, GitLab or `https://` URL; the name is suggested from the folder or repository
- remove a registry source
- set source priority (prefilled with the current one; 0 is the highest)
- build a catalog (`catalog.toml`) for local sources; fimod builds catalogs for local directories only, so the action is not offered on remote sources
- run setup for the official registry
- open mold details
- open a mold directly in the Playground

Registry molds are selected by name, for example:

```text
@mold-name
```

## 📁 Workspace Molds

Workspace Molds are discovered from the current VS Code workspace and any configured scan paths. They are useful for project-specific scripts that you edit and test locally.

Available actions include:

- open the mold source file
- run the mold on a file
- open mold details
- run mold tests
- open the mold in the Playground
- override the tests directory for that mold

Configure extra scan paths with:

```json
"fimod.mold.scanPaths": [
  "molds",
  "../shared-molds"
]
```

The view lists up to 500 molds and searches the first 5,000 Python files of each scanned folder. When a limit is reached, a message at the top of the view says so. Editing a Python file only re-reads that file; use Refresh to rescan everything.

### Actions In The Mold File

A Python file that looks like a mold (a `def transform(` function or a `# fimod:` directive) shows actions above `def transform`:

```python
Open in Playground · Run Tests
def transform(data, args, **_):
```

**Run Tests** appears only when the mold's tests directory exists (see [Mold Tests](#mold-tests)). Hide both actions with:

```json
"fimod.mold.codeLens": false
```

## 📖 Mold Detail View

The Mold Detail view gives one page for understanding a mold:

- documentation from a local README or GitHub URL
- full source code
- an **Open in Playground** action with the current mold already selected

Open it from either the Registry Molds or Workspace Molds view.

Mold Detail does not provide a separate execution surface. Playground is the single place for input, format, argument, live-watch, and output controls.

## ✅ Mold Tests

Workspace molds can be tested from the sidebar. The default tests directory pattern is:

```json
"fimod.mold.testsDirPattern": "${workspaceFolder}/tests-molds/${moldName}"
```

Supported placeholders:

- `${workspaceFolder}`
- `${moldDir}`
- `${moldName}`

Per-mold overrides set from the Workspace Molds context menu take precedence.

## 🧪 Working In The Playground

The fastest mold-authoring loop is:

1. Open a Workspace Mold in the Playground.
2. Load or paste representative input.
3. Keep live mode on.
4. Edit the mold source file.
5. Watch output and errors update automatically.

Use `Fimod: Shape` only when you are ready to apply the result to a real file.

## 🛠️ Related Guides

- [Usage guide](usage.md)
- [Playground guide](playground.md)
- [Troubleshooting](troubleshooting.md)
