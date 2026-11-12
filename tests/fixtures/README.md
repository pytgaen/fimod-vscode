# Test fixtures

Automated-test fixtures only. Manual examples belong under `examples/` and should use the real `fimod` binary.

- `bin/fake-fimod.mjs` — minimal fake CLI for automated integration tests.
- `workspace/` — VS Code integration-test workspace. `scripts/prepare-test-workspace.mjs` writes `workspace/.vscode/settings.json` before `npm test` so tests use the fake CLI.
- `workspace-mold/` — external local-mold folder used by integration tests for `fimod.mold.scanPaths`.
- `samples/` — reusable data samples for tests.
