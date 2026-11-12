# Project Analysis

Date: 2026-08-09

Last updated: 2026-08-11

## Scope

This review covers the current `chore/agentic-config` worktree, including the uncommitted Claymation implementation, extension architecture, fimod CLI integration, tests, CI, packaging, release configuration, and runtime dependencies.

The original review was read-only. The resolutions recorded below were implemented locally while preserving existing tracked and untracked changes.

## Verdict

The project has a sound architectural foundation, a clear boundary between the VS Code UI and the fimod CLI, and a useful automated test suite. R1 through R12 have been resolved in the current worktree. Remaining concerns are listed under additional confirmed gaps.

## Findings

### R1 [Resolved 2026-08-10] The local VSIX included private agent data

- Historical evidence: before the correction, `.vscodeignore` did not exclude `.pi/**` or `.memsearch/**`.
- Observed behavior: `npm run package` included approximately 6 MB of `.pi/sessions` logs, `.memsearch` memory, prompts, and agent configuration in `fimod-vscode-0.2.0.vsix`.
- Impact: a locally distributed VSIX may disclose conversations, local paths, project context, or secrets.
- Recommended correction:
  - exclude all agent-specific directories in `.vscodeignore`;
  - prefer a packaging allowlist over a growing denylist;
  - inspect every release artifact with `vsce ls` or an equivalent automated check.

Before the fix, a clean GitHub Actions checkout did not contain these untracked local files, but local packaging reproduced the leak and committing any of the directories would also have affected CI artifacts.

Resolution:

- `.vscodeignore` now excludes `.pi`, `.pi/**`, `.memsearch`, `.memsearch/**`, and `AGENTS.md`.
- `scripts/verify-vsix-contents.mjs` rejects archives containing the sensitive paths and is now executed automatically by `npm run package`.
- `npm run package` regenerated an approximately 352 KB VSIX containing 26 expected files instead of the previous archive containing agent data.
- A direct archive-path check confirmed that no `.pi`, `.memsearch`, or `AGENTS.md` entry remains.
- A synthetic archive containing `extension/.pi/sessions/private.jsonl` was rejected by the verifier.

### R2 [Resolved 2026-08-10] Vulnerable dependencies and optional checksum verification

- Historical evidence: `package-lock.json` locked `tar` to `7.5.15`, `markdown-it` to `14.1.1`, and `linkify-it` to `5.0.0`.
- Runtime path: `src/binary.ts` extracts the downloaded fimod release archive with `tar.x`.
- Historical audit: `npm audit --omit=dev` reported one critical vulnerability for `tar`, one high vulnerability for `linkify-it`, and one moderate vulnerability for `markdown-it`.
- Historical integrity risk: installation continued when the checksum file or asset checksum was unavailable.
- Recommended correction:
  - update `tar`, `markdown-it`, and the lockfile;
  - make integrity verification mandatory before extraction;
  - add a runtime dependency audit to CI.

Resolution:

- Runtime dependencies now resolve to `tar 7.5.22`, `markdown-it 14.3.0`, and `linkify-it 5.0.2`.
- `npm audit fix` also updated vulnerable development and packaging transitive dependencies. Both the complete audit and runtime-only audit now report zero vulnerabilities.
- The checksum file must return HTTP 200 before the archive is downloaded.
- The sums parser requires one exact, valid, unambiguous SHA-256 entry for the selected asset. Substring filename matches and conflicting hashes are rejected.
- A downloaded archive is not extracted when its calculated SHA-256 differs from the expected value.
- CI and release workflows now run `npm audit --omit=dev --audit-level=moderate` after `npm ci`.
- Six checksum unit tests cover the valid release format, common filename markers, partial filenames, conflicting hashes, unavailable checksum files, and missing asset entries.

### R3 [Resolved 2026-08-10] A stale Claymation execution could overwrite a newer result

- Historical evidence: before the correction, `scheduleRun` invalidated an old run only after the debounce timer fired, while `updatePreviewPanes`, `runMoldPane`, and `runCommandPane` published results internally before the outer generation check.
- Scenario: a variable changes while an earlier fimod or command execution is still running. A new generation starts, but the earlier execution publishes its output before the generation check occurs.
- Impact: the panel may finish with output produced from an older variable value.
- Recommended correction:
  - pass the generation identifier into every asynchronous stage;
  - verify it before every `postPane` call;
  - cancel or terminate the previous process when a new generation starts.

Resolution:

- A generation is now allocated when a run is scheduled, rather than when its debounce timer eventually starts. This immediately invalidates the active run after a variable or watched-file change.
- Each run uses an isolated snapshot of its URI, specification, values, and command-variable options.
- Command-variable refresh, preview reads, mold approval and execution, command approval and execution, state publication, pane publication, status publication, and watcher synchronization all verify that the run remains current after asynchronous boundaries.
- Opening, reloading, deleting, or disposing a Claymation panel invalidates prior work. Asynchronous file loads return a candidate state that is committed only while their captured generation is still current.
- Run-specific webview messages contain their generation, and the webview rejects any message older than the latest generation announced by the extension host.
- Two regression tests confirm that a delayed older run cannot publish after a newer run and that a delayed older dialog cannot replace the latest selection.
- A VS Code integration test invokes the public `fimod.claymation.open` command, creates a real `WebviewPanel`, uses the real file watcher and `execFile` boundary, observes only messages that the webview's `postMessage` call accepted, and receives test-mode acknowledgements after the webview updated its actual DOM text.
- The same public scenario passes both with the deterministic fake CLI and with the installed `fimod 0.8.0` binary. The real-binary run uses different Monty workloads to make the old execution finish after the new execution without simulating process completion inside the extension.
- Existing fimod or shell processes are not terminated yet. Their obsolete results are discarded, while process cancellation remains part of R4.

Acceptance evidence and requirement traceability:

| Requirement                                                         | Concrete check                                                                                                                                 | Observed result                                                                               |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| A newly scheduled run owns subsequent publication                   | The public command ran overlapping workloads with both the deterministic fixture and real fimod: a slow `old` run followed by a fast `new` run | The second rerun used a higher generation and reached `idle`                                  |
| An older fimod result cannot replace a newer pane result            | The integration test waited beyond the slow process completion and inspected both accepted messages and DOM-render acknowledgements            | The `new` result remained last in the rendered pane; no `old` result was accepted or rendered |
| An obsolete run cannot publish final status or resynchronize the UI | The same overlapping run recorded generation-tagged status messages after the webview rendered them                                            | No rendered `idle` status was observed for the obsolete generation                            |
| Disposing the panel invalidates in-flight work                      | A 300 ms run was started, the real panel was disposed after its rendered `Running fimod…` message, and the test waited for completion          | No result or `idle` status from the disposed generation was rendered                          |
| Out-of-order open and picker dialogs cannot overwrite newer choices | A unit regression resolves two asynchronous requests in reverse order; two independent reviews traced the production gate usage                | Only the latest request is applied                                                            |
| The real fimod process boundary preserves publication correctness   | `fimod 0.8.0` executed a 50,000,000-iteration old workload and a 1,000-iteration new workload through `execFile`                               | The newer result remained visible after the real older process completed                      |
| Process termination remains separate from publication correctness   | The slow obsolete process was allowed to finish naturally                                                                                      | Its result was discarded, confirming R3 while leaving cancellation to R4                      |

The integration path now covers both a deterministic CLI fixture and the real installed fimod binary. It remains short of a fully acceptance-aligned manual workflow only because a test-mode-only API approves the mold instead of a person interacting with the modal dialog. It otherwise runs inside the real VS Code Extension Host and exercises the public command, panel, watcher, real CLI process boundary, webview messaging, generation filter, and actual DOM text updates.

### R4 [Major, R4a-R4c resolved 2026-08-10] External operations are not consistently bounded or cancellable

- `src/fimod.ts` still has no general execution timeout, but now accepts an `AbortSignal` and returns exit code 130 for an explicitly cancelled process.
- HTTP responses and managed-binary downloads are now bounded by configurable inactivity and size limits.
- Claymation preview files are now read through a byte-bounded helper instead of an unbounded `readFile` call.
- Impact: a hanging mold, slow server, unbounded response, or very large file can leave processes running, block a feature indefinitely, or exhaust Extension Host memory.

R4a process cancellation resolution:

- Every active Claymation generation owns an `AbortController`. Scheduling a newer generation, reloading, opening another file, or disposing the panel aborts the previous controller immediately.
- The fimod wrapper forwards the signal to `execFile`, preserves partial stdout and stderr, reports cancellation separately, and does not poison the version-guard cache when its version check is cancelled.
- Claymation shell commands now use `spawn` so their output, timeout, and process lifecycle are controlled explicitly. POSIX commands run in a detached process group and receive `SIGTERM` followed by `SIGKILL`; Windows uses `taskkill /T /F`.
- Obsolete fimod and shell work exits with code 130 and is still prevented from publishing by the R3 generation checks.
- The existing shell timeout and 10 MiB per-stream output limit now terminate the complete process group rather than only the immediate shell process.
- Integration evidence covers direct wrapper cancellation, watched-file replacement of an active fimod process, panel disposal during fimod and shell execution, successful shell output after the executor change, and the real `fimod 0.8.0` public Claymation workflow.

R4b HTTP resource-bound resolution:

- `httpGet` now enforces a configurable inactivity timeout across connection and response phases, rejects oversized `Content-Length` values before buffering, and stops chunked responses as soon as their accumulated size exceeds the limit.
- Redirects preserve the same timeout and size limits, are capped at five hops, and the previous response is destroyed before following the next location.
- Managed-binary archives stream into a `.part` file with a separate configurable size cap. Only complete downloads are installed. An existing destination is moved aside portably and restored if final installation fails; timeout, HTTP, stream, and size failures close the request and remove the partial file.
- The contributed defaults are `fimod.http.timeoutMs = 30000`, `fimod.http.maxResponseBytes = 10485760`, and `fimod.binary.maxDownloadBytes = 268435456`. Manifest minimums and maximums plus runtime clamping protect manually edited settings.
- Local HTTP-server tests cover redirects, normal buffered and streamed responses, advertised and chunked oversize responses, stalled connections and bodies, configuration propagation, complete-file installation, portable replacement of an existing destination, and partial-file cleanup.

R4c preview resource-bound resolution:

- `preview:` panes use `readUtf8FileBounded`, which opens the file once, checks its size, allocates at most the configured limit plus one byte, and reads only enough data to detect a file that grows beyond the limit after the size check.
- Files above `fimod.claymation.maxPreviewBytes` are not loaded or sent to the webview. The same value is also an aggregate per-run display budget across preview panes, including duplicate panes that render the same source. Pane messages are awaited sequentially so large payloads are not queued concurrently.
- Rejected panes display either the observed file size or the exhausted aggregate budget, plus the setting name so the user can make an explicit choice.
- The default limit is 1 MiB, with a 1 KiB minimum and 64 MiB maximum. Runtime clamping also protects manually edited settings.
- Unit tests cover exact byte boundaries, multibyte UTF-8 content, early rejection of a 32 MiB sparse file, and a Linux procfs file whose reported size is zero while it still returns content. A VS Code integration test exercises the public command, real panel and webview DOM, configured 1 KiB limit, per-file rejection, aggregate-budget rejection, watcher-triggered retries, and successful rendering after both conditions recover.

Remaining optional R4 follow-ups:

- A general fimod timeout and user-facing VS Code cancellation affordance remain separate follow-ups beyond the generation-driven cancellation delivered by R4a.

### R5 [Major, resolved 2026-08-11] The Claymation parser rejected valid standard TOML

- Historical evidence: the custom parser only joined multiline triple-quoted strings and rejected standard multiline arrays with `Expected key = value`.
- Resolution: the handwritten tokenizer and value parser were removed. Claymation now parses documents with the maintained, dependency-free `smol-toml` runtime package and keeps only project-specific schema normalization in `src/claymation.ts`.
- The integration uses the package's CommonJS export for compatibility with the extension's Node 18 esbuild target. TOML dates become stable ISO strings and lossless signed 64-bit integers become decimal strings before entering the existing `ClayValue` model. Values outside TOML's mandatory signed 64-bit range are rejected.
- Parsed user-keyed tables, variables, panes, runtime values, and command-variable options use null-prototype maps. Interpolation also requires an own property, so valid keys such as `__proto__` are preserved without prototype mutation or inherited-value substitution.
- Variable names are validated against the same grammar used by placeholders. Names that cannot be referenced, such as `1x`, `a b`, or an empty key, now fail at load time with a concise schema error.
- Parser failures are wrapped as `ClaymationParseError` with the TOML line and column while preserving concise user-facing messages.
- Unit regressions cover multiline arrays, trailing comments and commas, quoted table keys, numeric separators, dates, signed 64-bit boundaries and overflow, special prototype-like keys, variable-name validation, legacy inline-table definitions, multiline scripts, and invalid-document locations.
- A VS Code integration test invokes the public command with a table-defined `__proto__` variable and a multiline options array, then observes the safely interpolated preview through the real panel and rendered webview DOM.
- The packaged `json-inline.toml` example now demonstrates table-defined variables and a multiline array.

### R6 [Major, resolved 2026-08-11] Refreshing a command variable executed its shell command twice

- Historical evidence: the `refreshCommandVar` message path refreshed the selected command variable immediately and then scheduled a complete run, whose `refreshAllCommandVariables` stage executed it again.
- Resolution: a valid Refresh click now schedules exactly one immediate complete run. The standard run stage refreshes every command variable once, so the selected variable is not special-cased and dependencies retain their normal ordering.
- The existing generation gate and `AbortController` still invalidate pending timers and active work through `scheduleRun(0)`.
- A VS Code integration test opens the public Claymation panel, drives the actual Refresh button through the webview message boundary, establishes stable execution baselines for two command variables, changes the selected command's produced file path, and observes the dependent preview in the rendered DOM. The click adds exactly one execution to both command variables and the refreshed preview renders in a newer generation.

### R7 [Minor, resolved 2026-08-11] Values were shared between different Claymation files

- Historical evidence: `loadClaymation` reused the previous runtime values without checking whether the URI was unchanged.
- Impact: opening a second Claymation file with matching variable names could replace its defaults with values from the previous file and automatically run previews or molds with the wrong input.
- Resolution: runtime values are now preserved only when the previous and next Claymation URIs are identical. A different definition starts from its own defaults, while watcher-driven reloads of the same file keep the user's current values. A pending open has priority over reload requests from the current file, and the opening generation invalidates reload work that was already running.
- A VS Code integration test drives the public command through first-file open, same-file watcher reload, a deliberately blocked second-file open with an intervening stale reload request, and return to the first file. It observes preserved values on reload, isolated defaults across files, survival of the newer open, and the updated first-file default when returning from another definition.

### R8 [Minor, resolved 2026-08-11] The package exposed a missing changelog generator

- Historical evidence: `package.json` exposed `npm run changelog`, but its target `scripts/changelog.mjs` did not exist, so the command failed with `MODULE_NOT_FOUND`.
- Product decision: automatically generated changelogs were not sufficiently clear. Release notes are instead drafted with AI assistance from the release diff and structured commit history, then reviewed and approved by the maintainer.
- Resolution: the broken npm command was removed. The release documentation and project release skill now make the release-only, human-validated process explicit. `CHANGELOG.md` remains untouched outside the release workflow.

### R9 [Ergonomics, resolved 2026-08-11] Mold Detail duplicated Playground as a separate Try It surface

- Historical evidence: `src/moldDetail.ts` embedded its own input editor, format selectors, arguments, debug toggle, run control, output rendering, clipboard actions, resize behavior, and execution messaging while also delegating execution to the Playground engine.
- Impact: users had to distinguish Playground from a smaller Try It interface with overlapping behavior, while maintainers carried two webview implementations for the same experimentation workflow.
- Resolution: Mold Detail now focuses on documentation, source, formats, and arguments. Its single **Open in Playground** action opens the shared Playground with the displayed local or registry mold already selected. Registry selections retain their explicit `@source/name` qualification.
- The handoff invalidates and aborts an obsolete non-live execution before scheduling the selected mold. Generation checks discard obsolete non-live and live callbacks, preventing the previous transform from publishing under the new Playground state.
- The Mold Detail webview was reduced from 669 to approximately 320 lines, removing the duplicated execution UI and client-side result handling. The remaining button and tabs use explicit focus styles, ARIA relationships, roving tab focus, and arrow/Home/End keyboard navigation.
- Three VS Code integration tests invoke the public `fimod.moldShowDetail` command and production handoff. They cover a local mold with the duplicate controls removed, a source-qualified registry mold, and an existing non-live inline run that is terminated before the selected mold becomes the only published result.

### R10 [Release reliability, resolved 2026-08-11] Local and CI delivery paths could diverge

- Historical evidence: `Taskfile.yml` invoked `vsce package` directly while the canonical npm script also performed a production build and verified the VSIX contents. The Taskfile quality gate ran its dependencies concurrently, allowing test and production builds to write the same bundle. The tag-triggered release workflow accepted any `v*` tag without checking it against `package.json`. A trailing blank line in `.gitignore` also caused `git diff --check` to fail.
- Impact: local artifacts could differ from CI artifacts, concurrent quality-gate builds could race, and a mistyped tag could publish a VSIX whose manifest version did not match the GitHub Release tag.
- Resolution: both Taskfile delivery paths now run the canonical npm commands sequentially. `scripts/verify-release-version.mjs` accepts only the exact `v${package.version}` tag, and `release.yml` runs it against `GITHUB_REF_NAME` before audits, tests, packaging, or publication. Stable tags must also point to a commit reachable from `main`, while prerelease tags remain allowed on validation branches. The release guide documents the same split.
- Five unit tests exercise matching stable and prerelease tags, a rejected mismatched tag, the Taskfile delegation, sequential quality-gate ordering, stable-main enforcement, prerelease classification, and workflow ordering. Direct `task --force package` and `task --force quality-gate` acceptance runs both completed successfully, including the production VSIX content check.

### R11 [Ergonomics, resolved 2026-08-11] Public commands, menus, settings, and status signals were unnecessarily noisy

- Historical evidence: 18 of 20 contributed commands appeared in the Command Palette, including item-context commands that silently returned without a selected tree node. Fimod submenus repeated the `Fimod:` prefix, the Explorer submenu appeared on folders, tree actions duplicated the default Mold Detail click, Registry Setup occupied permanent title-toolbar space, and source removal appeared as an inline destructive action. All settings shared one undifferentiated section, and the status bar permanently displayed a healthy binary version.
- Resolution: commands now use the `Fimod` category with concise menu labels. Item-context commands are hidden from the Command Palette, file actions no longer appear on folders, duplicate Mold Detail context actions were removed, title and item actions were reduced and ordered, and source removal moved to a dedicated danger group. Settings are split into General, Shape, Molds, Advanced, and Experimental sections. The status bar is hidden while the binary is healthy and clears stale warning state after installation.
- Claymation remains complete and testable but hidden by default. `fimod.claymation.enabled` reveals its command in the Command Palette and editor or file menus when explicitly enabled. Its runtime settings remain available in the Experimental section, while public guides contain no onboarding and local examples are excluded from Git and VSIX packaging.
- Seven manifest tests enforce concise labels, context-only palette filtering, file-only Explorer menus, focused tree actions, explicit Claymation activation, grouped settings, and bounded-resource configuration. The production VSIX content check now also rejects internal example files.

### R12 [UI reliability, resolved 2026-08-11] Asynchronous UI work could publish stale state or outlive its owning surface

- Historical evidence: overlapping Mold Detail loads could replace a newer selection; Registry-to-Playground handoffs could lose the selected source; reused Playground watch processes retained callbacks from their first run; non-live option changes looked current; configured test-directory placeholders were stored but not expanded; Workspace Molds scans, watchers, and file reads were not isolated against stale or failing work; and Claymation watchers, shell processes, errors, and disposal were not consistently scoped to the active document and extension lifecycle.
- Resolution: Mold Detail and linked Playground input loads now use generation guards, non-live option changes explicitly mark output pending, reactivation respects manual mode, missing prerequisites mark previous output stale, and Save Output freezes the selected payload before the native dialog. Registry references remain qualified as `@source/name`, stored test paths are expanded before use, and the binary status reacts safely to `fimod.binaryPath` changes.
- Playground Watch lifecycle operations are serialized and latest-request gated. Obsolete temporary directories are removed before publication, an already-started obsolete process is terminated, and reused processes install the latest callback set before writing updated files so no result can be consumed only by obsolete callbacks. Callback and write failures trigger cleanup instead of leaving an unmanaged watch, while live edits invalidate previous UI callbacks before awaiting webview state publication.
- Workspace Molds discards obsolete scans, skips unreadable files independently, watches configured external roots, rebuilds those watchers after workspace-folder changes, interleaves roots under the 500-item limit, and disposes its debounce timer and watchers. Claymation scopes definition and data watcher callbacks to the active URI, catches asynchronous run failures, keeps silent command-variable failures visibly in an error state, exposes reload and deletion errors even without a stderr pane, avoids unchanged variable rerenders, clears force-kill timers, and aborts its panel, watchers, and active process during extension deactivation. Extension and status-bar lifecycle generations also prevent delayed binary initialization or version refreshes from reviving disposed UI.
- Fifteen regression tests cover path and registry normalization, two overlapping Mold Detail openings, manual and live Playground invalidation, callback handover during Watch file writes, same-tick and already-started Watch restarts, stale Workspace Molds scans, isolated read failures, external-root fairness and watcher rebuilds, visible Claymation run, reload, and silent command-variable failures, and disposed status-bar refreshes. The complete quality gate passes with 164 tests and a verified production VSIX.

## Additional confirmed gaps

Claymation intentionally remains undisclosed for now. Its lack of public onboarding is a product decision, not an ergonomic gap. The runtime remains covered through the registered command and an explicit experimental activation setting. Manual approval-modal interaction and a complete visual, keyboard, and screen-reader review still require testing in the Extension Development Host.

## Architecture summary

### Main components

- `src/extension.ts`: extension activation and top-level registration.
- `src/fimod.ts`: fimod process execution, version guard, stderr parsing, error formatting, and mold listing.
- `src/binary.ts`: managed binary detection, download, checksum handling, extraction, and updates.
- `src/shape.ts`: one-shot transformation workflow with preview and apply behavior.
- `src/registry.ts` and tree providers: registry and workspace mold discovery.
- `src/moldDetail.ts`: mold documentation and source display, with a handoff to the shared Playground.
- `src/playgroundEngine.ts`, `src/playgroundPanel.ts`, and `src/playgroundWatch.ts`: iterative Playground execution and watch mode.
- `src/claymation.ts` and `src/claymationPanel.ts`: current uncommitted Claymation specification and reactive panel implementation.

### Strengths

- fimod remains the source of truth for transformations and registry operations.
- CLI argument construction is centralized in `fimodArgs.ts`.
- TypeScript strict mode is enabled.
- Webviews use content security policies, nonces, and HTML escaping.
- Claymation shell execution checks Workspace Trust, requests modal approval, and applies a command timeout.
- Test fixtures use an isolated fake fimod binary.
- The migration from `tests-data` to `tests/fixtures` is internally consistent in the tested paths.

### Maintainability risks

Several UI modules combine state management, VS Code integration, HTML, CSS, and browser JavaScript in one file:

- `src/playgroundPanel.ts`: 1,208 lines.
- `src/moldDetail.ts`: approximately 320 lines after the R9 Playground consolidation.
- `src/claymationPanel.ts`: 801 lines.

This structure increases the cost of testing concurrency and UI state transitions. The most valuable extraction would be pure state-transition and execution-coordination functions, rather than a framework or broad UI rewrite.

## Ergonomics review

This assessment is based on the implementation and user documentation. It does not replace a manual accessibility and visual review in the VS Code Extension Development Host. The core workflow is generally effective, and R12 removes the confirmed stale-state and lifecycle failures in the overlapping execution surfaces. The current ergonomic assessment is approximately 7/10.

### Ergonomic strengths

- The Shape workflow is direct and efficient: command palette access, a keyboard shortcut, recent choices, format detection, a diff preview, and explicit confirmation before applying changes.
- The distinction between Shape and Playground is documented clearly. Shape modifies the source, while Playground supports read-only experimentation.
- Playground preserves the last valid output when a run fails, which supports iterative mold development without losing useful context.
- Registry Molds and Workspace Molds are separated clearly in the sidebar and expose relevant contextual actions.
- The managed binary flow reduces initial setup friction, and the status bar now appears only when the missing binary requires user action.

### Ergonomic weaknesses

#### Product model

R9 removed the separate Mold Detail Try It surface and made Playground the single place for public experimentation. The README now presents the core model explicitly:

- Shape: apply one transformation to a selection or file.
- Playground: experiment with input and mold content without modifying a source file.

Mold Detail is now an information surface with a direct handoff into Playground. Claymation remains deliberately absent from this public model until the product decision changes.

#### Context menu noise

R11 removed the default Claymation entries, folder actions, duplicated Mold Detail actions, and context-only commands from the public Command Palette. The experimental toggle restores Claymation only for maintainers who explicitly enable it.

#### Claymation predictability

The stale-result concurrency, duplicate command execution, cross-file state reuse, watcher ownership, invisible reload errors, and deactivation cleanup issues have been corrected. Newly opened definitions now start predictably from their own defaults, while same-file reloads preserve the current controls.

These fixes establish the predictable behavior required before visual polish.

#### Accessibility

The custom webviews contain almost no ARIA metadata and very limited explicit keyboard or focus management. Only one `aria-hidden` occurrence and one dedicated `keydown` handler were found across the main webviews. Native labels, logical focus order, keyboard operation, visible focus states, status announcements, and screen-reader semantics need a dedicated review.

#### Execution feedback and control

Claymation now reports `running`, `idle`, and visible error states, but it still does not provide user-triggered cancellation, detailed progress, or an explicit stale marker for every pane. Long-running fimod calls are cancelled when superseded where supported, but users still need a direct Stop action and clearer cancelling or cancelled feedback.

### Ergonomic priorities

1. [Completed for R9] Publish a clear product model and make Playground the single experimentation surface.
2. [Completed for R11] Keep Claymation undisclosed by default while preserving explicit maintainer activation and tests.
3. [Completed for R12] Preserve the predictability guarantees through generation-safe publication, serialized Watch lifecycle operations, process cancellation, current callback ownership, single-execution command refresh, and per-file state isolation.
4. Add explicit running, cancelling, cancelled, stale, success, and error states where appropriate.
5. Perform a complete keyboard and screen-reader accessibility pass on every webview.

## Verification results

| Check                                         | Result                                             |
| --------------------------------------------- | -------------------------------------------------- |
| `npm run typecheck`                           | Passed                                             |
| `npm run lint`                                | Passed                                             |
| `npm test`                                    | Passed, 164 tests total                            |
| `npm run package`                             | Passed, including the automatic VSIX content check |
| R1 VSIX sensitive-path check                  | Passed                                             |
| `npm audit --audit-level=low`                 | Passed, zero vulnerabilities                       |
| `npm audit --omit=dev --audit-level=moderate` | Passed, zero runtime vulnerabilities               |
| Standard TOML multiline-array workflow        | Passed through the public Claymation command       |
| Broken `changelog` npm script absent          | Passed, release workflow is intentionally assisted |
| `git diff --check`                            | Passed                                             |

The test suite contains 70 unit tests and 94 VS Code integration tests. It now exercises latest-run ordering, real fimod and fake-process cancellation, serialized and callback-safe Playground Watch restarts, immediate live-edit invalidation, shell-process-group cancellation, panel, extension, and status-bar disposal, successful and failed shell output, bounded HTTP, binary-download and Claymation-preview behavior, per-file state isolation, stale-reload versus open ordering, overlapping Mold Detail selection, source-qualified and generation-safe Mold Detail-to-Playground handoffs, tolerant and fair Workspace Molds discovery across workspace-folder changes, release tag/version consistency, ergonomic manifest invariants, and the Claymation workflow through real panel, watcher, CLI, webview-message, and rendered-DOM boundaries. Manual approval-modal interaction and complete visual accessibility remain uncovered.

## Recommended order of work

1. [Completed for R1] Remove private and agent-specific files from the VSIX and enforce an automated artifact-content gate.
2. [Completed for R2] Update vulnerable dependencies, require checksum verification, and enforce the runtime audit in CI and release workflows.
3. [Completed for R3] Make Claymation result publication generation-safe across runs, reloads, and panel disposal.
4. [R4a-R4c completed] Consider a general fimod timeout and explicit user-facing cancellation if desired.
5. [Completed for R5] Keep TOML parsing delegated to the compliant runtime dependency and schema logic local.
6. [Completed for R6] Route a command-variable Refresh through one complete run so each command variable executes once.
7. [Completed for R7] Isolate runtime values by Claymation URI while preserving same-file reload values.
8. [Completed for R8] Remove broken changelog automation and keep release-only AI-assisted, human-reviewed release notes.
9. [Completed for R9] Remove Mold Detail's duplicate Try It surface and hand the selected mold to Playground.
10. [Deferred by product decision] Do not expand Claymation onboarding or public visibility yet.
11. [Completed for R10] Align Taskfile packaging, serialize its quality gate, clean the diff, and reject release tags that do not match `package.json`.
12. [Completed for R11] Reduce command, menu, settings, and status-bar noise while keeping Claymation hidden by default and explicitly activatable for maintainers.
13. [Completed for R12] Eliminate confirmed stale-state, watcher ownership, callback generation, scan-cache, and extension-lifecycle failures across the native trees and webviews.
