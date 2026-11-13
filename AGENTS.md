# AGENTS.md

## Project

VS Code extension for [fimod](https://github.com/pytgaen/fimod), a Rust CLI that transforms structured data files using embedded Python "mold" scripts.

Phase notes live in `notes/` (for example `notes/phase3.md`). The fimod CLI reference is in the upstream [fimod repo](https://github.com/pytgaen/fimod).

## Stack

- **Language**: TypeScript
- **Package manager**: npm (via mise for Node.js install)
- **Bundler**: esbuild
- **Target runtime**: VS Code's embedded Node.js (do not use Bun/Deno-specific APIs)
- **VS Code API**: TreeDataProvider, WebviewPanel, CodeLensProvider, CompletionItemProvider, TestController

## Build & Dev Commands

```bash
npm install                  # Install dependencies
npm run compile              # Build with esbuild
npm run watch                # Watch mode
npm run lint                 # ESLint
npm run typecheck            # TypeScript typecheck
npm test                     # Unit + integration tests
npm run test:contract        # Contract tests against a real fimod (PATH or FIMOD_CONTRACT_BINARY)
npm run package              # Build .vsix for distribution
```

To test the extension manually: press F5 in VS Code to launch the Extension Development Host.

## Architecture

The extension wraps the `fimod` CLI binary — no Rust logic is duplicated in TypeScript.

All fimod interactions go through `child_process.execFile("fimod", [...args])` or the existing wrapper functions in `src/fimod.ts`:

- **stdout** = transformed data (JSON, YAML, etc.) — this is the result
- **stderr** = debug info, messages (`msg_*`), errors — show in Output Channel or diagnostics
- **Exit code**: 0 = success, 1 = error/fail, 2 = CLI error

Key principle: the extension is a UI layer over the CLI. If fimod cannot do it, the extension should not reimplement it.

## Code Style

- No classes for simple modules — prefer functions + interfaces.
- Prefix all VS Code commands with `fimod.`.
- Prefix all settings with `fimod.`.
- Keep webview HTML/CSS minimal — no heavy frameworks (no React, no Svelte).
- Error handling: always capture stderr separately, show user-friendly messages via `vscode.window.showErrorMessage`, and put details in the Output Channel.
- Code, comments, docs intended for the repository, and commit messages are in English.

## Agentic Workflow

Default flow for code changes:

1. Inspect affected files before editing.
2. Keep fimod CLI as the source of truth; never duplicate Rust CLI logic in TypeScript.
3. Prefer small focused edits with clear user-facing behavior.
4. Update `package.json` contributions when adding commands, settings, views, menus, or keybindings.
5. Add or adjust tests when behavior changes.
6. Run validation depending on scope:
   - Docs/config only: usually no test required, but run targeted checks if relevant.
   - TypeScript source changes: `npm run typecheck && npm run lint`.
   - CLI wrapper, binary management, playground, or command flow changes: `npm test`.
   - Packaging/release changes: `npm run package`.
7. Do not modify `CHANGELOG.md` except through the release workflow.
8. Ask before any remote Git operation (`push`, PR creation, tag push, GitHub release action).

## Testing

Use the VS Code extension testing framework (`@vscode/test-electron` or `@vscode/test-cli`).

Unit test fimod CLI wrapper functions independently where possible. Integration tests may use `tests/fixtures/bin/fake-fimod.mjs` and the prepared test workspace.

## Release / Prerelease Skills

Project-specific skills live in `.agents/skills/`:

- `release-workflow`: full stable release flow with changelog, version bump, tag, and GitHub Release.
- `prerelease-workflow`: CI artifact validation via `develop`, no tag and no GitHub Release.

Respect their invariants when the user asks for release, prerelease, CI artifact validation, version bump, or shipping.

## Design Philosophy

Same as fimod: reason from the end-user perspective first. Before implementing a UI element, imagine the user clicking it for the first time. Does it make sense? Is it clean?
