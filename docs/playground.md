# 🧪 Playground Guide

The Playground is a read-only workspace for shaping data without changing a file. Use it to tune a mold against real input, try an inline expression, inspect errors, and copy or save the output when it looks right.

Open it from:

- the command palette: `Fimod: Open Playground`
- the editor or explorer context menu: **Fimod > Open Playground**
- Registry Molds or Workspace Molds: right-click a mold and choose **Open Playground**
- Mold Detail: choose **Open in Playground** to carry the displayed mold into the shared Playground

## 📥 Input Sources

Choose the data you want to transform:

- load from the current editor or a file
- paste from the clipboard
- type directly in the scratchpad

The Playground can handle the same formats as `fimod`: JSON, YAML, TOML, CSV, NDJSON, and plain text.

## 🧩 Mold Sources

Choose how the input is transformed:

- pick a Registry Mold such as `@mold-name`
- pick a Workspace Mold file
- type an inline Python expression
- write a full inline mold script

Inline expressions are fastest for exploration:

```python
data["items"][:10]
```

Use a full mold script when the transformation needs helpers, branching, or reusable logic:

```python
def transform(data):
    return [row for row in data if row.get("active")]
```

## 🔁 Live Mode

Live mode is enabled by default. The Playground uses `fimod shape --watch` so results refresh while you edit the input or a watched Workspace Mold file.

The watch process is reused when possible, so editing inline input or inline script content does not restart the whole session. It restarts when the underlying watched mold path changes.

Turn live mode off when you want to make several edits and run manually.

## 🧰 Toolbar

The Playground toolbar gives quick access to:

- input and output format overrides
- mold arguments
- live mode
- manual rerun
- registry refresh
- copy output
- save output

Use format overrides when file extensions or pasted content do not give enough information for automatic detection.

## 🚨 Errors

Transform errors are shown in the Playground without clearing the last valid output. This makes it safe to iterate on a mold that temporarily fails.

Error details preserve useful CLI diagnostics and tracebacks, while the visible summary stays short enough to scan.

## ✅ When To Use Shape Instead

The Playground does not write back to the source file. When the transformation is ready, use `Fimod: Shape` to apply it to an editor selection or file.

## 🛠️ Related Guides

- [Usage guide](usage.md)
- [Molds guide](molds.md)
- [Troubleshooting](troubleshooting.md)
