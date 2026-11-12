# 🚀 Usage Guide

Fimod for VS Code turns the `fimod` CLI into editor workflows for shaping JSON, YAML, TOML, CSV, NDJSON, and plain text.

Use this guide when you want to transform a file and write the result back to your editor. Use the [Playground guide](playground.md) when you want to experiment without modifying a file.

## ✨ Shape A File

The main workflow is `Fimod: Shape`.

1. Open a supported data file.
2. Select text, or leave the selection empty to use the whole file.
3. Run `Fimod: Shape` from the command palette, press `Ctrl+Shift+M` (`Cmd+Shift+M` on macOS), or right-click a file in the explorer and choose **Fimod > Shape**.
4. Pick a mold, reuse a recent choice, or type an inline Python expression.
5. Review the preview, then apply the result.

Inline expressions are useful for one-off transformations:

```python
[x for x in data if x["active"]]
```

Reusable transformations should live in mold scripts so they can be shared, tested, and opened from the sidebar.

## 👁️ Preview And Formats

The Shape picker includes title-bar controls:

- **Preview** toggles whether a diff is shown before the result is applied.
- **Format** switches between automatic format detection and manual input/output format selection.

The picker title shows the current state, for example:

```text
preview: on · formats: auto
```

Automatic detection uses the VS Code language id, file extension, and content. Manual mode is useful for pasted text, uncommon extensions, or when input and output formats differ.

## 🧭 Recent Choices

Recent molds and expressions appear at the top of the Shape picker. The history is saved across VS Code sessions.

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
  "fimod.shape.formatDetection": "auto",
  "fimod.shape.historySize": 3
}
```

- `fimod.binaryPath`: path to a manually installed `fimod` binary. Leave empty to use `PATH` or the managed binary.
- `fimod.shape.preview`: show a diff before applying transformations.
- `fimod.shape.debug`: pass `--debug` to `fimod shape`.
- `fimod.shape.formatDetection`: use `"auto"` or `"manual"`.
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
