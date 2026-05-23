# Changelog

All notable changes to the Fimod VS Code extension are documented here.

The format is based on [Conventional Commits](https://www.conventionalcommits.org/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] — 2026-05-23

### Highlights

- ✨ Shape and Playground now cover the full edit-test-debug loop: debug a shape run, try inline transformations, and watch Playground output refresh while input or workspace molds change.

### Features

- **shape:** add debug mode and pass `--debug` through to `fimod shape`.
- **playground:** add live re-runs through `fimod shape --watch`.
- **playground:** add inline expressions, inline scripts, and source tracking for file-backed sessions.
- **playground:** keep workspace mold selection available from editor and explorer launches.

### Bug Fixes

- **playground:** preserve transform errors without clearing the last valid output.
- **binary:** require `fimod` 0.7.0 or newer for watch-backed workflows.
- **ui:** align Workspace Molds labels across commands, views, and docs.

### Documentation

- Add dedicated guides for Usage, Playground, Molds, and Troubleshooting.
- Document GitHub VSIX installation, Shape debug mode, and the beta/rc-to-stable release flow.

### Release Notes

- Publish `0.2.0` as the first stable line after the `0.1.0-beta.2` prerelease.
- Refresh npm dependencies and package metadata used by the VSIX build.

## [0.1.0-beta.2] — 2026-04-25

### Features

- **playground:** add Playground panel
- **binary:** add auto-update check and bump esbuild to 0.25.0

### Documentation

- **release-workflow:** add notes/release-workflow.md reference doc
- **changelog:** convert CHANGELOG.md to Conventional Commits format

## [0.1.0-beta.1] — 2026-04-12

### Features

- **shape:** `Fimod: Shape` command with quick pick (molds + inline Python expressions)
- **shape:** diff preview with toggleable preview/format modes
- **shape:** recent history for molds and expressions
- **registry:** Registry Explorer sidebar view (sources, priorities, setup)
- **molds:** Local Molds sidebar view (open, run, test, details)
- **molds:** mold detail panel with README, source, mini playground
- **ui:** status bar indicator with fimod version
- **install:** auto-download of the fimod binary
