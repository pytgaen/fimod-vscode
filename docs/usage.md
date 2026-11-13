# 🚀 Usage Guide

Fimod for VS Code turns the `fimod` CLI into editor workflows for shaping JSON, YAML, TOML, CSV, NDJSON, and plain text.

Use this guide when you want to transform a file and write the result back to your editor. Use the [Playground guide](playground.md) when you want to experiment without modifying a file.

## ✨ Shape A File

The main workflow is `Fimod: Shape`.

1. Open a supported data file.
2. Select text, or leave the selection empty to use the whole file.
3. Run `Fimod: Shape` from the command palette, press `Ctrl+Shift+M` (`Cmd+Shift+M` on macOS), or right-click a file in the explorer and choose **Fimod > Shape**.
4. Pick a mold, reuse a recent choice, or type an inline Python expression.
5. Fill in the mold's arguments, if it declares any.
6. Review the diff, then click **✓ Apply** or **✗ Discard** in its title bar.

Inline expressions are useful for one-off transformations:

```python
[x for x in data if x["active"]]
```

Reusable transformations should live in mold scripts so they can be shared, tested, and opened from the sidebar.

## 🧩 Mold Arguments

When the chosen mold declares arguments with `# fimod: arg=...` directives, Shape asks for each one in turn and passes them as `--arg name=value`:

```text
Fimod: Shape · @with_threshold · argument 1/3
col — Numeric column name to compute the threshold on
```

The prompt shows the declared type, whether the argument is required, and its default. Leave an optional argument empty to skip it. The values you enter are remembered per mold and prefilled the next time. `fimod` validates the values and reports its own error if one is wrong.

## 👁️ Review And Apply

With preview on, Shape opens a diff of the selection or file. The diff stays scrollable while you read it:

- **✓ Apply** in the diff title bar writes the result to the document.
- **⊕ Save to New File**, offered when the output format differs from the input (JSON to YAML, for example), writes the result to a new file next to the source, named after it, and leaves the document unchanged.
- **✗ Discard**, or closing the diff, leaves the document unchanged.

Both actions are also in the Command Palette while a preview is open.

## 🎛️ Picker Options And Formats

The Shape picker lists recent choices first, then workspace molds, registry molds, and two options at the bottom:

- **Formats** chooses the input and output formats instead of detecting them.
- **Preview** toggles whether a diff is shown before the result is applied.

Changing an option keeps what you have typed. The picker title shows the current state, for example:

```text
Fimod: Shape · Formats auto (json -> json) · Preview on
```

Automatic detection uses the VS Code language id, then the file extension, then the content. Choosing formats by hand is useful for pasted text, uncommon extensions, or when input and output formats differ.

## ✏️ Fixing An Expression

When an inline expression fails, the error notification offers **Edit Expression**: the picker reopens with the expression already typed, so you can fix it and run it again. Recent expressions also have an ✎ button in the picker to edit them before running.

## 📐 Indented Selections

When you select a block inside a larger file, such as a nested YAML mapping, Shape removes the block's common indentation before calling `fimod` and puts it back on the result. The rest of the file keeps its layout. Comments inside the selected YAML block are still dropped by `fimod`.

## 🧭 Recent Choices

Recent molds and expressions appear at the top of the Shape picker, so pressing Enter repeats the last one. The history is saved across VS Code sessions.

Control the number of entries with:

```json
"fimod.shape.historySize": 3
```

Set it to `0` if you do not want recent choices in the picker.

## 🐞 Debug Mode

Enable debug output when you need to inspect how `fimod shape` runs:

```json
"fimod.shape.debug": true
```

The extension passes `--debug` to the `fimod shape` subcommand. This is useful when a mold behaves differently than expected or when you need more CLI diagnostics.

## ⚙️ Useful Settings

```json
{
  "fimod.binaryPath": "",
  "fimod.shape.preview": true,
  "fimod.shape.debug": false,
  "fimod.shape.historySize": 3
}
```

- `fimod.binaryPath`: path to a manually installed `fimod` binary. Leave empty to use `PATH` or the managed binary.
- `fimod.shape.preview`: show a diff before applying transformations.
- `fimod.shape.debug`: pass `--debug` to `fimod shape`.
- `fimod.shape.historySize`: number of recent choices shown in the picker.

## 🛠️ Advanced Limits

These safety limits normally do not need to be changed:

```json
{
  "fimod.http.timeoutMs": 30000,
  "fimod.http.maxResponseBytes": 10485760,
  "fimod.binary.maxDownloadBytes": 268435456
}
```

- `fimod.http.timeoutMs`: maximum network inactivity while connecting or receiving HTTP data.
- `fimod.http.maxResponseBytes`: maximum buffered HTTP response size for metadata, catalogs, and checksums.
- `fimod.binary.maxDownloadBytes`: maximum managed fimod archive size streamed to disk.

## 🧪 Related Guides

- [Playground guide](playground.md)
- [Molds guide](molds.md)
- [Troubleshooting](troubleshooting.md)
