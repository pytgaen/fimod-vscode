# Project Review — Product, Ergonomics, Bugs and Performance

Date: 2026-11-13

Last updated: 2026-11-13, after the Shape, clean-up, Playground, contract, discoverability and Claymation test work on `fix/review-findings`

## Scope

This note summarises a review of the extension held on 12 and 13 November 2026. It covers the product value of the extension inside VS Code, the logic, ergonomics, discoverability and performance of the current features, and the defects found along the way.

- **State reviewed:** branch `chore/agentic-config` at `13abaf2` (extension `0.3.0-beta.1`). Line numbers refer to that commit.
- **CLI used for reproductions:** the installed `fimod 0.12.1` standard build. The CLI repository was read at `feat/monty-1.6.0` (`4e42849`, fimod 0.13.0).
- **Status:** the findings below describe `13abaf2`. The fixes made since are listed under [Resolution status](#resolution-status) and marked where each finding appears.

The review covered the public surfaces: Shape, Playground, the Registry Molds and Workspace Molds trees, Mold Detail, and managed-binary installation. Three terms recur below:

- **Shape** applies one transformation to the active selection or file, with an optional diff before applying.
- **Playground** is the side panel used to experiment with an input and a mold without modifying a file.
- **Mold Detail** is the panel that shows a mold's documentation, source and arguments.

### What was run

- During the review: `npm ci`, `npm run typecheck`, `npm run lint` and the 70 unit tests all passed. Reproductions were run against the CLI binary, replaying the extension's logic where needed. The extension itself was never launched, and the integration tests were not run.
- During the fixes: the full suite ran after each change, ending at 85 unit and 111 integration tests, together with typecheck, lint, the Prettier check and `npm run package`.

### Evidence labels

Each finding carries one of these labels:

- **Reproduced** — the failure was observed by running a command; see the appendix.
- **Measured** — a timing taken on the maintainer's WSL2 machine.
- **Read in code** — deduced from the source without running it.
- **To confirm** — plausible from the source, but it needs a run in the Extension Development Host.

## Verdict

The foundation is sound. The CLI stays the single source of truth, the split between Shape and Playground is clear, and the concurrency guards in the Playground and its live mode hold up under review.

The extension serves the person who _applies_ a mold well and the person who _writes_ one poorly. The CLI roadmap places the lasting value in "write, test, publish", which is the part the extension covers least.

Three high-severity bugs and one real performance problem on large outputs were found. Several ergonomic details undermine Shape, the feature a new user meets first.

## Resolution status

Work done on branch `fix/review-findings`, created from `13abaf2`. Nothing has been pushed.

| Commit                 | Content                                                                                               |
| ---------------------- | ----------------------------------------------------------------------------------------------------- |
| `a05f197`              | Dependency update, CI and release workflows on Node 22                                                |
| `fc03a19`              | Fixes for the eight bugs listed under [Bugs](#bugs), with tests and a realistic fake CLI              |
| `ad2e81f`              | This note                                                                                             |
| `d545269`              | The managed binary becomes fimod's fast build                                                         |
| `fa68c2b`              | First resolution status in this note                                                                  |
| `0d7e072` to `052a0be` | Shape: immediate picker, expression editing, argument prompts, apply from the diff, indentation, docs |
| `b978436` to `4762d0c` | Clean-up: remembered download refusal, duplicates removed, Dependabot rule, this note                 |
| `9bf589f` to `badaff6` | Playground: large outputs, open in editor and search, editing keys, mold messages, docs               |
| `12471f8` to `8da264c` | Contract suite against a real fimod, and the two mismatches it found                                  |
| `c6295e2` to `a8409e1` | Save to New File, Ctrl+Alt+M shortcut, mold CodeLens                                                  |
| `5890daf`, `dab92f3`   | Claymation: no-op reloads skipped, watchers kept; flaky test stabilised                               |
| `e67a72e` to `ce600e0` | Finishing touches: registry forms, Build Catalog fix, Playground, Shape and scan performance          |

### Dependencies (`a05f197`)

- The runtime audit had regressed since August: `markdown-it` (high) and `smol-toml` (moderate). CI runs `npm audit --omit=dev --audit-level=moderate`, so it would have failed. Updating within the existing ranges fixed both; the runtime audit is clean.
- Major versions adopted: mocha 12, `@vscode/test-electron` 3, `@vscode/test-cli` 0.0.15, `@vscode/vsce` 4, `markdown-it` 15 (it ships its own types, so `@types/markdown-it` was removed) and `@types/yauzl` 3, now a dev dependency.
- These tools require Node 22. The CI and release workflows moved from Node 20 to 22; `mise` already used 22.
- `@types/vscode` is pinned to `1.85.0`. The range update had raised it to 1.146, which allows APIs missing from the declared minimum VS Code and makes `vsce` refuse to package.
- Prettier 3.10 reformats union types; three files were reformatted so the pre-commit check passes.

Still open:

- 14 moderate advisories remain in development tools (`glob` and `minimatch`, pulled by eslint, mocha and vsce). The fixed versions are new majors those tools do not accept yet. They are not in the VSIX and CI does not audit them.
- `@types/node` is at 25 while VS Code 1.85 runs Node 18 and esbuild targets `node18`. Aligning it is a separate decision.
- TypeScript 7 was not adopted.

### Bugs (`fc03a19`)

All eight bugs are fixed and each has a test; see the Status column under [Bugs](#bugs). Two choices made with the maintainer:

- A saved mold runs from its real path; only an editor with unsaved changes goes through a temporary copy. A templated mold therefore works once saved, but not while it has unsaved edits.
- The source of a GitHub registry mold is still not shown: `fimod mold show` returns no source location for it. This needs a field in the CLI.

The fake CLI now mirrors fimod 0.12 output: upper-case levels, `Error:` followed by a `Caused by:` chain, the `registry` field, and `mold show --path`. That gap is what hid two of the bugs.

The same commit also fixes two items listed under ergonomics: the error toast now gives the cause, and Shape detects CSV and TOML from the file extension.

### Managed binary (`d545269`)

The managed binary is now `fimod-fast`, installed under the same path, `<storage>/bin/fimod`. Checked against the real v0.13.0 release: the archive contains `fimod-fast`, its checksum matches the published file, and it answers `fimod 0.13.0 fast (Monty 1.5.0)` in 2 to 4 ms. The archive grows from 3.8 to 7.9 MB.

By maintainer decision there is no migration and no setting: a managed standard build switches at the next fimod update, or immediately with `Fimod: Download / Update Binary`. A `fimod` on `PATH` or set with `fimod.binaryPath` is unchanged.

### Shape (`0d7e072` to `052a0be`)

One commit per change, each with tests:

- **Picker** (`0d7e072`): opens at once and fills in molds as they load; recent choices first, so Enter repeats the last one; Formats and Preview options at the bottom; changing an option keeps the typed text. A test accepts the first item while `mold list` is still delayed by three seconds.
- **Expression editing** (`c6569c8`): a failed expression offers "Edit Expression", which reopens the picker prefilled; recent expressions have an edit button.
- **Arguments** (`68fa289`): Shape asks for each argument the mold declares (type, requirement, default), passes them as `--arg`, and remembers the values per mold. fimod remains the validator.
- **Apply from the diff** (`a423896`): ✓ Apply and ✗ Discard in the diff title bar replace the modal dialog; closing the diff discards.
- **Indentation** (`3b4e369`): a block selected inside a larger file keeps its indentation. Checked with the real fimod on a nested YAML block.
- **Docs** (`052a0be`): the usage guide and README describe the new workflow.

The two clicks inside notifications and the picker (Edit Expression, the edit button) are not reachable from automated tests and were not checked by hand.

### Clean-up (`b978436` to `4762d0c`)

- **Download refusal remembered** (`b978436`): cancelling the "Fimod binary not found" prompt stops it from returning in every window; the status bar still offers the download. The refusal is forgotten once a binary is found or installed.
- **Duplicates removed** (`2760b26`): `fimod.shapeNew`, `fimod.shapeWizard` and its picker, the second format picker, the title-bar toggles left in the Playground picker, and the `fimod.shape.formatDetection` setting, which had no effect.
- **Dependabot** (`49f8ee5`): the 11 open Dependabot pull requests were closed and their branches deleted, all covered by `a05f197`. A rule now ignores `@types/vscode`, pinned to `engines.vscode`.

### Playground (`9bf589f` to `badaff6`)

- **Large outputs** (`9bf589f`): above 256 KB the output is shown as plain text with a notice, instead of freezing the panel in highlight.js. A 1 MB output now renders in about 20 ms.
- **Open in Editor and search** (`e0f16cc`): the output opens in an untitled editor with the matching language; Ctrl+F searches the panel.
- **Editing keys** (`34aca81`): Tab and Shift+Tab indent and outdent, Escape then Tab leaves the field, Ctrl+Enter sends pending edits and runs.
- **Mold messages** (`7ec9c4e`): the `msg_*` and debug lines of a successful run appear in a collapsible Messages list, in live and manual modes. `print()` cannot appear there: outside watch mode fimod writes it to stdout.
- **Tab switch** (`34a0a81`): the suspected loss of content is not real; the panel keeps its output when hidden behind another tab. A test now covers it.
- **Docs** (`badaff6`): the Playground guide describes the changes.

Two test-infrastructure defects surfaced on the way. The fake CLI exited before flushing stdout, which truncated outputs above 64 KB; it now waits for the write. An escaped newline broke the generated webview script silently; a unit test now checks that the script parses.

Ctrl+F and the click on the Open in Editor button are not covered by automated tests.

### Contract with the real CLI (`12471f8` to `8da264c`)

`npm run test:contract` runs the extension's own parsing against a real fimod, taken from `PATH` or `FIMOD_CONTRACT_BINARY`. It uses an isolated `HOME` and cache with a local registry, so it reads no user configuration and needs no network. It checks the version, `registry list`, `mold list`, `mold show` with typed arguments, stderr prefixes and error causes, watch-mode messages, and every format the extension offers. `npm test` skips it and keeps using the fake CLI; CI does not run it yet, by maintainer decision.

It passes against fimod 0.12.1 and 0.8.0; 0.7.0, the declared minimum, was not tried. It found two mismatches, both fixed:

- **`raw` format** (`12471f8`): Shape and the Playground offered it, but fimod rejects it with `-e` and `-m` and refuses it as input. It is no longer offered.
- **Registry priority** (`03bb942`): `registry list` omits `priority` until one is set. Sources without one now sort last and show "not set" instead of "undefined".

### Shape and discoverability (`c6295e2` to `a8409e1`)

- **Save to New File** (`c6295e2`): when the output format differs from the input, the preview diff offers ⊕ Save to New File between Apply and Discard. The result goes to a new file proposed next to the source with the new extension; the document is unchanged.
- **Shortcut** (`6e08da6`): Shape moves from `Ctrl+Shift+M`, the Problems panel shortcut, to `Ctrl+Alt+M` (`Cmd+Alt+M` on macOS). It is unused in VS Code 1.146's default keybindings on Linux; the popular Code Runner extension also uses it.
- **CodeLens** (`a8409e1`): mold files show "Open in Playground" above `def transform`, plus "Run Tests" when the tests directory exists. The `fimod.mold.codeLens` setting hides them.

### Claymation test stability (`5890daf`, `dab92f3`)

The preview-budget test failed about half the time, before this work as well. Traces showed that change events for files written before the panel opened arrive afterwards. They reloaded an unchanged definition and started an extra run, while the test assumed the first run stayed current.

- **Claymation** (`5890daf`): a definition saved without changes no longer reloads the panel and cancels the run in progress. Data-file watchers are kept while their path is unchanged and are set up when a run starts, instead of being recreated after each run with a moment where changes were lost.
- **Test** (`dab92f3`): it waits for the run the panel settles on. It then passed 10 times out of 10, and the Claymation suite 3 times out of 3.

### Finishing touches (`e67a72e` to `ce600e0`)

- **Registries** (`e67a72e`):
  - **Build Catalog** never worked with a real fimod. It passed `--path`, which `build-catalog` rejects with exit 2; the fake CLI had no `registry` commands, so no test saw it. It now passes `--registry <name>`, is offered on local sources only (fimod refuses remote ones), and from the Command Palette lists the local sources plus any folder.
  - **Add Source** starts with a choice between a local folder, with a folder picker, and a GitHub, GitLab or `https://` URL. The name is suggested from the folder or repository. The prompts survive a focus change, and names with spaces, `/` or `@`, or already taken, are refused.
  - **Set Priority** is prefilled with the current value.
  - The fake CLI now mirrors `registry list`, `add`, `set-priority` and `build-catalog`, with fimod's argument rules. The contract suite checks `build-catalog` against the real binary.
- **Playground** (`c6003b2`):
  - The edited text is no longer posted back to the webview. It was sent after every edit and again at the end of each run.
  - Live mode keeps only the last 50 stderr lines.
- **Shape** (`49f248e`): the result is always written with `-o` to a private temporary directory, so the 24 MB stdout cap no longer applies.
  - Side effect, checked against fimod 0.12.1: a mold's `print()` output used to land in the document, since fimod writes it to stdout. It now goes to the Output channel.
- **Workspace Molds** (`ce600e0`):
  - Results are cached per file. A change re-reads one file; a creation or deletion lists files again but reads only the new one.
  - Up to 5,000 Python files per folder are searched and 500 molds shown. A message at the top of the view says when a limit is reached.

Still open:

- The scan passes its own exclude list to `findFiles`, which disables `files.exclude`. `fimod.mold.scanPaths` only adds folders, so a user cannot narrow the workspace scan.
- Claymation reads fimod's result from stdout too, with the same 24 MB cap. It was not changed.
- The new forms and the view message were checked only by automated tests, not by hand.

## Claymation

Claymation was left out of this review by maintainer decision. It is a layer built on top of fimod and a planned evolution of the product; it does not conflict with the principle that the extension is a UI layer over the CLI. Its code was not reviewed for bugs here, apart from the test stability fix described above.

## Delivery state

- Commit `13abaf2` exists only locally. No remote branch contains it.
- That single commit changes 67 files (+6721/−1650) and mixes the Claymation panel, security fixes, ergonomic changes and a test reorganisation.
- `main` is still at release 0.2.0 (23 May 2026). According to `notes/project-analysis-2026-08-09.md` (R1, R2), the vulnerable `tar` dependency and the optional checksum verification are fixed only on this branch, so the published release still has them.
- The extension is not on the Marketplace. Installation goes through a VSIX from GitHub Releases.

## Product vision

### What the extension adds over the terminal

1. **It acts where the data already is.** A selection is transformed, diffed and applied in place. The CLI only works on whole files. This replaces a trip to the terminal, or to an online converter where the data gets pasted.
2. **The result is visible while writing.** The live Playground replaces re-running a command and re-reading its output.
3. **Molds can be discovered without knowing the commands.** Registries, READMEs and arguments are browsable, and the binary installs itself.

### Frustrations the extension can address

| Frustration                                 | Today                                                                                                                                                                                                | What the extension could do                                              |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| "My editor does not know fimod."            | The fifty or so built-ins (`dp_get`, `msg_info`, `gk_fail`, …) have no stubs. The CLI repository declares them to ruff in `molds/.ruff.toml`.                                                        | Completion, hover documentation and signatures in mold files.            |
| "I write the expression blind."             | The Shape picker shows neither the data nor the result before validation.                                                                                                                            | Preview while typing; suggest the keys actually present in the data.     |
| "It works. Now what?"                       | An expression tuned in the Playground stays there. No command creates a mold or a test case.                                                                                                         | "Save as mold" and "Freeze as test" (input, expected output, arguments). |
| "A test fails and I cannot see why."        | `fimod mold test` prints `✗ case — expected: … got: …` on one line; the extension shows a toast.                                                                                                     | A diff of expected against actual, and an "accept output" action.        |
| "I wanted to change a block, not the file." | fimod drops YAML comments. A selected, indented YAML block comes back at column 0 and `src/shape.ts` does not re-indent it. _Indentation kept since `3b4e369`; comments are still dropped by fimod._ | Re-indent to the selection, so the rest of the file is untouched.        |
| "I have forty manifests."                   | Shape handles one file and ignores multi-selection.                                                                                                                                                  | Folder or multi-selection, one mold, and a diff preview before applying. |

The first row is an inference: Pylance was not run on a mold. Stubs, the test diff and key suggestions all need the CLI to supply the data, so that it remains the source of truth.

### Agents

The CLI evaluation note lists as a strength that an AI writes Python more reliably than jq, and does so inside a sandbox. Today the documented route is to copy `SKILL.md` so that the agent calls fimod through the shell. The extension could expose fimod as a tool of the VS Code chat agent: the agent proposes the expression, fimod runs it in its sandbox, and the user sees the diff before applying. The VS Code tool API is newer than the declared `engines.vscode` of `^1.85.0`; this needs checking.

## Assessment of current capabilities

| Axis         | Verdict                                        | Main obstacle                                       |
| ------------ | ---------------------------------------------- | --------------------------------------------------- |
| Logic        | Good model, a few inconsistencies              | Format conversion lands in the wrong file           |
| Ergonomics   | Shape is the right idea, undermined by details | The diff preview cannot be read in full             |
| Discoverable | Fine for a fimod user, weak for a newcomer     | Nothing guides a first try                          |
| Performance  | Sound architecture, latency everywhere         | 210 to 400 ms for every call to the standard binary |

### Logic

- **Conversion.** The CLI roadmap calls format conversion the entry point of the product, yet Shape can only replace in place (`src/shape.ts:180-182`). Converting JSON to YAML leaves YAML inside a `.json` file. _The preview offers Save to New File since `c6295e2`._
- **Vocabulary.** The CLI says "registry"; the extension says "source" inside a view named "Registry Molds". "Run Mold…" is in fact Shape preceded by a file dialog, and it modifies the chosen file (`src/commands.ts:172-182`).
- **Stale documentation.** `README.md` and `docs/usage.md` describe title-bar toggle buttons that the current Shape picker no longer has. _Fixed in `052a0be`._
- **Leftovers.** `fimod.shape` and `fimod.shapeNew` are identical (`src/extension.ts:34-39`), `src/moldPicker.ts` still carries three picker variants, and two different format pickers exist. _Removed in `2760b26`._
- **Dead setting.** `fimod.shape.formatDetection: manual` is ignored by the current picker (`src/moldPicker.ts:541-582`). _Setting removed in `2760b26`._

### Discoverability

- `Ctrl+Shift+M` is VS Code's default shortcut for the Problems panel. The extension takes it whenever the editor has focus. _Moved to `Ctrl+Alt+M` in `6e08da6`._
- There is no first-run walkthrough. After installation the user sees an icon and a download prompt, with no example to try.
- The extension activates on `onStartupFinished` (`package.json:36-38`) and `ensureBinary` does not remember a refusal (`src/binary.ts:429-470`). Without a binary, the download prompt returns in every window, even in an unrelated project. _The refusal is remembered since `b978436`._
- A mold file open in the editor signals nothing: there is no button to run or test it. _CodeLens added in `a8409e1`._
- Several CLI capabilities are not surfaced: chaining, CSV options, HTTP input, and arguments in Shape.

What works: the activity-bar icon, the empty states with a setup link, and a Command Palette reduced to nine commands.

## Ergonomics by surface

### Shape

- **The diff cannot be read in full.** The diff opens and a modal "Apply this transform?" follows immediately (`src/shape.ts:150-152`). A modal blocks the window, so the diff cannot be scrolled. Read in code. _Fixed in `a423896`._
- **Options come before history** in the picker. `Ctrl+Shift+M` then Enter opens the format choice, not the last transformation. _Fixed in `0d7e072`._
- **Toggling an option recreates the picker** (`src/moldPicker.ts:550-570`), which loses an expression already typed. _Fixed in `0d7e072`._
- **The error toast does not give the cause.** The extension shows the first line of stderr while the cause is on the last one. Reproduced. _Fixed in `fc03a19`._
- **An expression cannot be edited after a failure.** History re-runs it as is and nothing prefills the input, so fixing a typo means retyping everything. _Fixed in `c6569c8`._
- **Shape passes no `--arg`** (`src/shape.ts:103-110`). A mold with a required typed argument fails with `arg error: threshold is required (expected int)` and cannot be applied from Shape. The extension already receives the argument metadata from `fimod mold show`. _Fixed in `68fa289`._
- **CSV and TOML detection.** `detectFormat` reads the editor language and never the file extension (`src/format.ts:12-28`). Without a dedicated VS Code extension, a `.csv` file is plain text and is sent as `txt`. To confirm. _Fixed in `fc03a19`: the file extension now takes precedence over the plain-text language._

What works: the edit stays undoable, the document version is re-checked before applying, and the status bar is silent while the binary is healthy.

### Playground

- **Tab leaves the field instead of indenting.** There is no keyboard handler, so a multi-line `def transform` is indented by hand, and no `Ctrl+Enter` runs the transform. _Fixed in `34aca81`._
- **Mold messages are invisible.** On a successful run only stdout is returned (`src/playgroundEngine.ts:31-41`), so `msg_info`, `print` and the Debug checkbox show nothing in the panel. _Fixed in `7ec9c4e` for `msg_*` and debug output; `print()` goes to stdout outside watch mode._
- **The output cannot be searched**, and it can only be copied or saved, not opened in an editor. _Fixed in `e0f16cc`._
- **Input and output sit side by side** in a panel that itself opens beside the editor, which leaves each about a quarter of the window.
- **Arguments are free text** (`key=value` lines), although the mold's declared arguments are known.
- **State may be lost on a tab switch.** The panel content is not retained when hidden, and no state is re-sent when it returns (`src/playgroundPanel.ts:201-207`). Mold Detail opens in the same column, so this would be common. To confirm. _Not confirmed: a test in `34a0a81` shows the output survives a tab switch without a rerun._

What works: the last valid output stays visible after an error, empty states pulse the next action, and live mode uses a single `--watch` process.

### Registries and tests

- **Add Source** is two bare input boxes that close as soon as the window loses focus, for example to copy a URL, and it offers no folder picker for a local path (`src/commands.ts:95-106`). _Fixed in `e67a72e`._
- **Set Priority** is not prefilled with the current value, and **Show Source Details** is a toast. _Priority prefilled since `e67a72e`; the details are still a toast._
- **Build Catalog** is offered on GitHub sources, where it cannot work: the menu condition does not look at the source kind. _Fixed in `e67a72e`, which also found that it failed on every source: fimod rejects `--path`._
- **A mold's tests directory** override is stored in workspace state under an absolute path (`src/commands.ts:24-33`). It is invisible and cannot be shared with a team.

## Bugs

| Severity | Defect                                                                                                                                                                                              | Evidence                                                                                          | Status                                                         |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| High     | Managed-binary installation fails when the temporary directory and the extension storage are on different filesystems. `src/binary.ts:328` renames from one to the other.                           | Reproduced: `EXDEV: cross-device link not permitted`. Not visible under WSL, which uses one disk. | Fixed: the download work directory is inside the storage       |
| High     | In the Playground, YAML, CSV or TOML input fails unless the format is set by hand. The loaded file's extension is ignored and fimod falls back to JSON (`src/playgroundPanel.ts:507`).              | Reproduced: `expected ident at line 1 column 2`.                                                  | Fixed: format from the file extension, passed in non-live mode |
| High     | A mold open in an editor tab is copied alone into a temporary directory before each run (`src/playgroundEngine.ts:16-29`, `src/playgroundWatch.ts:143-148`). Files next to it are no longer found.  | Reproduced with `git_changelog`: `Cannot resolve template path`. The same mold, closed, works.    | Fixed for saved molds; unsaved edits still use a copy          |
| Medium   | Message levels are never recognised. The CLI writes `[INFO]`, `[WARN]`, `[ERROR]`; the pattern in `src/fimod.ts:67` only accepts lower case, and `[FAIL]` does not exist in the CLI.                | Reproduced: an info line is reported as the error.                                                | Fixed                                                          |
| Medium   | Mold Detail never shows the arguments of a workspace mold (`src/moldDetail.ts:74-79`), nor the source of a GitHub registry mold.                                                                    | `fimod mold show` returns `"source_path": null` for `pick_fields`.                                | Arguments fixed; registry source needs a CLI field             |
| Low      | `listMolds()` reads `source` where the CLI returns `registry` (`src/fimod.ts:319`). The Shape picker builds `@name` without a registry, so two molds with the same name give two identical entries. | Read in code.                                                                                     | Fixed: shared names become `@registry/name`                    |
| Low      | "Save Output" proposes `playground-output.json-compact`: the format name is used as the file extension (`src/playgroundPanel.ts:747-749`).                                                          | Read in code.                                                                                     | Fixed                                                          |
| Low      | After an outdated fimod on `PATH` is upgraded, the extension keeps rejecting it until the window is reloaded (`src/fimod.ts:115-137`).                                                              | Read in code.                                                                                     | Fixed: only a successful check is cached                       |

All fixes are in `fc03a19`. The fake CLI used by the tests hid two of these. `tests/fixtures/bin/fake-fimod.mjs:99` returns `source`, and `src/test/integration/fimod.test.ts:33-46` asserts lower-case levels. The tests therefore validate the extension's assumptions and not the CLI's actual output.

## Performance

| Problem                                                                                                                                                                                   | Evidence                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Every call to the standard binary pays its start-up cost. The managed binary is the UPX-packed standard build (`src/binary.ts:296`). _Fixed for the managed binary in `d545269`._         | Measured: 210 to 400 ms for `fimod --version`, against 4 to 8 ms for `fimod-fast`.                   |
| The Shape picker appears only after the workspace mold scan and `fimod mold list` (`src/shape.ts:71`, `src/moldPicker.ts:548`). _Fixed in `0d7e072`._                                     | Read in code: two fimod launches on first use, with no indicator.                                    |
| Two or three `fimod --version` calls run at every window start-up and share no cache.                                                                                                     | Read in code.                                                                                        |
| Playground output is highlighted in one synchronous pass with no size limit (`src/playgroundView.ts:295-303`). _Fixed in `9bf589f`._                                                      | Measured in Node: 0.7 s for 1.2 MB, 3.3 s for 6.3 MB, 31 s for 25 MB. The panel is frozen meanwhile. |
| Every edit sends the whole input text back to the panel (`src/playgroundPanel.ts:322-326`). _Fixed in `c6003b2`._                                                                         | Read in code: negligible for kilobytes, heavy for megabytes.                                         |
| The stderr buffer of live mode grows for the whole session (`src/playgroundWatch.ts:173-181`). _Fixed in `c6003b2`._                                                                      | Read in code.                                                                                        |
| Shape output is capped at 24 MB while input goes through stdin up to 20 MB (`src/fimod.ts:163`, `src/shape.ts:17`). _Fixed in `49f248e`._                                                 | Read in code: a compact 15 MB JSON, re-indented, can exceed the cap.                                 |
| Workspace Molds reads up to 500 `.py` files and rescans on every Python file change (`src/localMoldsTree.ts:207`). Molds beyond the first 500 files are not listed. _Fixed in `ce600e0`._ | Read in code.                                                                                        |

No race was found in the Playground runs or in live mode, and HTTP downloads are bounded in size and duration.

## Dependencies on the CLI

Several improvements need the CLI to move first, or already have what they need there.

- **Machine-readable test output.** `fimod mold test` only prints text. The CLI roadmap lists "machine-readable and/or JUnit output" under 0.11. A Test Explorer integration and a diff of expected against actual depend on it.
- **Clean tracebacks.** CLI commit `b3aa1c2`, not yet released, makes tracebacks name the mold and the user's line. This is the prerequisite for diagnostics on mold lines. With 0.12.1, traces point at a generated `mold.py`.
- **Argument metadata.** `fimod mold show --output-format json` already exposes `type`, `optional` and `default` for typed arguments, and `--path` works on a local file. The extension kept only the name and description (`src/registry.ts:27`). _Mold Detail uses them since `fc03a19`, Shape since `68fa289`._
- **Registry mold source.** `fimod mold show` returns `"source_path": null` for a GitHub registry mold. Showing its source in Mold Detail needs the CLI to expose a source location.
- **Stubs for built-ins.** None exist. They should come from the CLI so that the list has one owner.
- **A faster binary.** Releases already ship `fimod-fast-<tag>-<triple>` archives without UPX. The binary inside is named `fimod-fast`. _Adopted in `d545269`._
- **Version drift.** The extension requires 0.7.0 and, according to the August note, its real-binary tests ran on 0.8.0. The CLI is at 0.13.0, with a breaking 0.12. A contract test against the real binary (`mold list`, `mold show`, `registry list`, stderr prefixes) would catch this class of defect. _Added in `8da264c`; it passes against 0.12.1 and 0.8.0._

## Decisions for the maintainer

Decided:

- The managed binary is `fimod-fast`, with no setting and no migration (`d545269`).
- A saved mold runs from its real path; unsaved edits use a temporary copy (`fc03a19`).
- Apply and Discard live in the diff title bar (`a423896`); argument values are remembered per mold (`68fa289`).
- The duplicate Shape commands and the `fimod.shape.formatDetection` setting are removed (`2760b26`).

Still open:

- Whether to push the branch as is, and whether the security fixes should be released ahead of the rest. Pushing `fix/review-findings` also publishes `13abaf2`.
- Whether to align `@types/node` with the Node 18 runtime of VS Code 1.85.
- Where the built-in stubs should be generated.
- How to rank the writing workflow (save as mold, freeze as test) against the fixes below.

## Proposed order of work

1. Push the branch and release the security fixes. _Open._
2. Fix the three high-severity bugs and the message-level pattern. _Done in `fc03a19`, with the five other bugs._
3. Make Shape reliable: argument prompts, the real cause in the error toast, a re-editable expression, a non-blocking apply action, history first, re-indentation of a selection. _Done: error toast in `fc03a19`, the rest in `0d7e072` to `3b4e369`._
4. Reduce latency: `fimod-fast` for the managed binary, open the picker immediately, remember a refused download. _Done: `d545269`, `0d7e072` and `b978436`._
5. Add a contract test against the real binary. _Done in `8da264c`._
6. In the CLI, add machine-readable `mold test` output; then build Test Explorer and diagnostics on it.
7. Build the writing workflow: save as mold, freeze as test.
8. Improve Playground editing: Tab, `Ctrl+Enter`, a messages area, search, and a size guard on highlighting. _Done in `9bf589f` to `badaff6`._

## Limits of this review

- The extension was never launched by hand. The integration tests ran during the fixes, but the remaining items marked "To confirm" still need a manual check in the Extension Development Host.
- Timings come from one WSL2 machine and vary with load.
- The claim about Pylance and fimod built-ins is an inference from the ruff configuration.
- Claymation was not reviewed.

## Appendix — Reproductions

All commands use `fimod 0.12.1`.

Message levels. The extension's parser classifies both lines as plain output and reports `Fimod transform failed: loading 3 rows (exit 1).`:

```text
$ echo '{}' | fimod s -e 'msg_info("loading 3 rows") or gk_fail("input has no id column")'
[INFO] loading 3 rows
[ERROR] input has no id column
```

Error cause. The toast shows the first line; the cause is the last:

```text
$ echo '{"name":"a"}' | fimod s -e 'data["nmae"]'
Error: in step 1/1 (-e 'data["nmae"]')
…
    KeyError: nmae
```

Playground formats. This is what the Playground sends for YAML input with no format override:

```text
$ printf 'name: api\nreplicas: 2\n' | fimod s -e 'data'
…
    expected ident at line 1 column 2
```

Mold copied alone. Paths are relative to the CLI repository:

```text
$ mkdir /tmp/copy && cp molds/git_changelog/git_changelog.py /tmp/copy/
$ fimod s -i tests-molds/git_changelog/basic.input.json -m /tmp/copy/git_changelog.py
Error: in step 1/1 (/tmp/copy/git_changelog.py)

Caused by:
    External function 'tpl_render_from_mold' failed: Cannot resolve template path
    '/tmp/copy/templates/changelog.md.j2': No such file or directory (os error 2)
```

Rename across filesystems. `/dev/shm` stands in for a temporary directory on tmpfs:

```text
$ touch /dev/shm/x && node -e 'require("fs").renameSync("/dev/shm/x", process.env.HOME + "/x")'
EXDEV: cross-device link not permitted
```

CSV sent as plain text:

```text
$ printf 'name,age\nana,42\nbob,7\n' | fimod s --input-format txt --output-format txt \
    -e '[r for r in data if int(r["age"]) > 30]'
…
    TypeError: string indices must be integers, not 'str'
```

Indented YAML selection. The output loses the indentation of the selection:

```text
$ printf '    image: nginx:1.25\n    replicas: 2\n' | fimod s --input-format yaml --output-format yaml \
    -e '{**data, "replicas": 3}'
image: nginx:1.25
replicas: 3
```

Required typed argument, with a mold declaring `# fimod: arg=threshold:int`:

```text
$ echo '[{"score":1}]' | fimod s -m typed.py
Error: in step 1/1 (typed.py)

Caused by:
    arg error: threshold is required (expected int)
```

Start-up time, five runs each, in milliseconds:

```text
fimod      --version   232 248 233 243 240
fimod-fast --version     4   4   4   4  20
```
