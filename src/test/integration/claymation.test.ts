import * as assert from "assert";
import * as path from "node:path";
import { access, readFile, rm, writeFile } from "node:fs/promises";
import * as vscode from "vscode";
import type { FimodExtensionApi } from "../../extension.js";
import type { ClaymationHostMessage, ClaymationRenderedMessage } from "../../claymationPanel.js";

const EXTENSION_ID = "pytgaen.fimod-vscode";
const USE_REAL_FIMOD = process.env.FIMOD_REAL_ACCEPTANCE === "1";

const REAL_FIMOD_ITERATIONS: Record<number, number> = {
  0: 1_000,
  10: 1_000,
  300: 20_000_000,
  500: 50_000_000,
};

/**
 * Wait until a run finishes (idle) with the expected panes and no newer run starts
 * within `quietMs`; returns that run's generation.
 */
async function waitForSettledRun(
  messages: ClaymationRenderedMessage[],
  isExpected: (generation: number) => boolean,
  quietMs = 400,
  timeoutMs = 5_000,
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const idle = [...messages].reverse().find((message) => message.type === "status" && message.status === "idle");
    const generation = idle?.generation;
    if (generation !== undefined && isExpected(generation)) {
      const seen = messages.length;
      await new Promise((resolve) => setTimeout(resolve, quietMs));
      if (!messages.slice(seen).some((message) => (message.generation ?? -1) > generation)) return generation;
      continue;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`No settled run with the expected panes. Observed: ${JSON.stringify(messages)}`);
}

function waitForMessage<T>(messages: T[], predicate: (message: T) => boolean, timeoutMs = 5_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const message = messages.find(predicate);
      if (message) {
        clearInterval(timer);
        resolve(message);
      } else if (Date.now() - started >= timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out waiting for Claymation message. Observed: ${JSON.stringify(messages)}`));
      }
    }, 20);
  });
}

async function waitForFile(filePath: string, timeoutMs = 5_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      await access(filePath);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  throw new Error(`Timed out waiting for file: ${filePath}`);
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function waitForExecutionCount(filePath: string, expected: number, timeoutMs = 5_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const count = (await readFile(filePath, "utf8")).split("\n").filter(Boolean).length;
      if (count >= expected) return;
    } catch {
      // The command has not created its counter yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${expected} executions in ${filePath}`);
}

async function readExecutionCount(filePath: string): Promise<number> {
  try {
    return (await readFile(filePath, "utf8")).split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
}

async function waitForStableExecutionCount(filePath: string, quietMs = 300, timeoutMs = 5_000): Promise<number> {
  const started = Date.now();
  let lastCount = -1;
  let stableSince = started;
  while (Date.now() - started < timeoutMs) {
    const count = await readExecutionCount(filePath);
    if (count !== lastCount) {
      lastCount = count;
      stableSince = Date.now();
    } else if (count > 0 && Date.now() - stableSince >= quietMs) {
      return count;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for a stable execution count in ${filePath}`);
}

function shellQuote(value: string): string {
  if (process.platform === "win32") return `"${value.replaceAll('"', '""')}"`;
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

suite("Claymation concurrent reruns", () => {
  test("the public command keeps the newer mold result when an older run finishes last", async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, "Expected the integration test workspace");

    const extension = vscode.extensions.getExtension<FimodExtensionApi>(EXTENSION_ID);
    assert.ok(extension, `Extension ${EXTENSION_ID} not found`);
    const api = await extension.activate();
    const claymation = api.testing?.claymation;
    assert.ok(claymation, "Claymation testing API is available only in ExtensionMode.Test");

    const inputPath = path.join(folder.uri.fsPath, "claymation-r3-input.json");
    const claymationPath = path.join(folder.uri.fsPath, "claymation-r3.toml");
    const oldStartedPath = path.join(folder.uri.fsPath, "claymation-r4a-old-started");
    const oldCancelledPath = path.join(folder.uri.fsPath, "claymation-r4a-old-cancelled");
    const oldCompletedPath = path.join(folder.uri.fsPath, "claymation-r4a-old-completed");
    const disposedStartedPath = path.join(folder.uri.fsPath, "claymation-r4a-disposed-started");
    const disposedCancelledPath = path.join(folder.uri.fsPath, "claymation-r4a-disposed-cancelled");
    const disposedCompletedPath = path.join(folder.uri.fsPath, "claymation-r4a-disposed-completed");
    const claymationUri = vscode.Uri.file(claymationPath);
    const messages: ClaymationHostMessage[] = [];
    const renderedMessages: ClaymationRenderedMessage[] = [];
    const subscription = claymation.onDidPostMessage((message) => messages.push(message));
    const renderedSubscription = claymation.onDidRenderMessage((message) => renderedMessages.push(message));

    const writeInput = async (value: string, delayMs: number) => {
      const input = USE_REAL_FIMOD
        ? { value, n: REAL_FIMOD_ITERATIONS[delayMs] }
        : {
            value,
            __delay_ms: delayMs,
            ...(value === "old"
              ? {
                  __started_path: oldStartedPath,
                  __cancelled_path: oldCancelledPath,
                  __completed_path: oldCompletedPath,
                }
              : value === "disposed"
                ? {
                    __started_path: disposedStartedPath,
                    __cancelled_path: disposedCancelledPath,
                    __completed_path: disposedCompletedPath,
                  }
                : {}),
          };
      await writeFile(inputPath, JSON.stringify(input), "utf8");
    };
    const moldScript = USE_REAL_FIMOD ? '{"value": data["value"], "burn": sum(range(data["n"]))}' : "data";

    try {
      await writeInput("base", 0);
      await writeFile(
        claymationPath,
        `version = "1"

[meta]
name = "R3 integration"

[vars]
file = { type = "filepicker", default = "claymation-r3-input.json" }

[mold]
input = "{file}"
script = ${JSON.stringify(moldScript)}

[layout]
grid = "o"

[layout.panes]
o = { source = "mold", title = "Result" }
`,
        "utf8",
      );
      claymation.approveMold(claymationUri, `expression: ${moldScript}`);

      await vscode.commands.executeCommand("fimod.claymation.open", claymationUri);
      const baseResult = await waitForMessage(
        renderedMessages,
        (message) => message.type === "pane" && message.source === "mold" && message.text.includes('"base"'),
      );
      assert.strictEqual(baseResult.type, "pane");
      const baseGeneration = baseResult.generation ?? -1;
      await waitForMessage(
        renderedMessages,
        (message) => message.type === "status" && message.status === "idle" && message.generation === baseGeneration,
      );

      await writeInput("old", 500);
      const oldRun = await waitForMessage(
        renderedMessages,
        (message) =>
          message.type === "pane" &&
          message.source === "mold" &&
          message.text === "Running fimod…" &&
          (message.generation ?? -1) > baseGeneration,
      );
      assert.strictEqual(oldRun.type, "pane");
      const oldGeneration = oldRun.generation ?? -1;
      if (!USE_REAL_FIMOD) await waitForFile(oldStartedPath);

      await writeInput("new", 10);
      const newResult = await waitForMessage(
        renderedMessages,
        (message) =>
          message.type === "pane" &&
          message.source === "mold" &&
          message.text.includes('"new"') &&
          (message.generation ?? -1) > oldGeneration,
      );
      assert.strictEqual(newResult.type, "pane");
      const newGeneration = newResult.generation ?? -1;
      await waitForMessage(
        renderedMessages,
        (message) => message.type === "status" && message.status === "idle" && message.generation === newGeneration,
      );

      await new Promise((resolve) => setTimeout(resolve, USE_REAL_FIMOD ? 1_300 : 600));
      if (!USE_REAL_FIMOD) {
        if (process.platform !== "win32") await waitForFile(oldCancelledPath);
        assert.strictEqual(await fileExists(oldCompletedPath), false, "The obsolete fimod process completed normally");
      }
      const publishedResults = renderedMessages.filter(
        (message): message is Extract<ClaymationRenderedMessage, { type: "pane" }> =>
          message.type === "pane" && message.source === "mold" && message.text !== "Running fimod…",
      );
      const acceptedResults = messages.filter(
        (message): message is Extract<ClaymationHostMessage, { type: "pane" }> =>
          message.type === "pane" && message.source === "mold" && message.text !== "Running fimod…",
      );
      assert.ok(
        !acceptedResults.some((message) => message.text.includes('"old"')),
        "The webview accepted the obsolete result",
      );
      assert.ok(
        acceptedResults.at(-1)?.text.includes('"new"'),
        "The webview boundary should accept the newest result last",
      );
      assert.ok(
        !publishedResults.some((message) => message.text.includes('"old"')),
        "The obsolete result was rendered",
      );
      assert.ok(
        publishedResults.at(-1)?.text.includes('"new"'),
        "The latest visible result should come from the newest run",
      );
      assert.ok(
        !renderedMessages.some(
          (message) => message.type === "status" && message.status === "idle" && message.generation === oldGeneration,
        ),
        "The obsolete run must not publish an idle status",
      );

      await writeInput("disposed", 300);
      const disposedRun = await waitForMessage(
        renderedMessages,
        (message) =>
          message.type === "pane" &&
          message.source === "mold" &&
          message.text === "Running fimod…" &&
          (message.generation ?? -1) > newGeneration,
      );
      assert.strictEqual(disposedRun.type, "pane");
      const disposedGeneration = disposedRun.generation ?? -1;
      if (!USE_REAL_FIMOD) await waitForFile(disposedStartedPath);
      claymation.dispose();
      await new Promise((resolve) => setTimeout(resolve, USE_REAL_FIMOD ? 700 : 400));
      if (!USE_REAL_FIMOD) {
        if (process.platform !== "win32") await waitForFile(disposedCancelledPath);
        assert.strictEqual(
          await fileExists(disposedCompletedPath),
          false,
          "The disposed panel's fimod process completed normally",
        );
      }
      assert.ok(
        !renderedMessages.some(
          (message) => message.type === "pane" && message.source === "mold" && message.text.includes('"disposed"'),
        ),
        "A disposed panel must not accept the in-flight result",
      );
      assert.ok(
        !renderedMessages.some(
          (message) =>
            message.type === "status" && message.status === "idle" && message.generation === disposedGeneration,
        ),
        "A disposed panel must not accept the in-flight idle status",
      );
    } finally {
      subscription.dispose();
      renderedSubscription.dispose();
      claymation.dispose();
      await Promise.all(
        [
          inputPath,
          claymationPath,
          oldStartedPath,
          oldCancelledPath,
          oldCompletedPath,
          disposedStartedPath,
          disposedCancelledPath,
          disposedCompletedPath,
        ].map((filePath) => rm(filePath, { force: true })),
      );
    }
  });

  test("disposing the public panel terminates its shell process", async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, "Expected the integration test workspace");
    const extension = vscode.extensions.getExtension<FimodExtensionApi>(EXTENSION_ID);
    assert.ok(extension, `Extension ${EXTENSION_ID} not found`);
    const api = await extension.activate();
    const claymation = api.testing?.claymation;
    assert.ok(claymation, "Claymation testing API is available only in ExtensionMode.Test");

    const claymationPath = path.join(folder.uri.fsPath, "claymation-r4a-shell.toml");
    const startedPath = path.join(folder.uri.fsPath, "claymation-r4a-shell-started");
    const cancelledPath = path.join(folder.uri.fsPath, "claymation-r4a-shell-cancelled");
    const completedPath = path.join(folder.uri.fsPath, "claymation-r4a-shell-completed");
    const scriptPath = path.resolve(folder.uri.fsPath, "..", "bin", "slow-command.mjs");
    const command = [process.execPath, scriptPath, startedPath, cancelledPath, completedPath, "1200"]
      .map(shellQuote)
      .join(" ");
    const claymationUri = vscode.Uri.file(claymationPath);

    try {
      await writeFile(
        claymationPath,
        `version = "1"

[meta]
name = "R4a shell cancellation"

[command]
template = ${JSON.stringify(command)}
timeout_ms = 5000

[layout]
grid = "c"

[layout.panes]
c = { source = "command", title = "Command" }
`,
        "utf8",
      );
      claymation.approveShell(claymationUri, command);

      await vscode.commands.executeCommand("fimod.claymation.open", claymationUri);
      await waitForFile(startedPath);
      claymation.dispose();
      await new Promise((resolve) => setTimeout(resolve, 1_500));

      assert.strictEqual(await fileExists(completedPath), false, "The disposed shell process completed normally");
      if (process.platform !== "win32") await waitForFile(cancelledPath);
    } finally {
      claymation.dispose();
      await Promise.all(
        [claymationPath, startedPath, cancelledPath, completedPath].map((filePath) => rm(filePath, { force: true })),
      );
    }
  });

  test("the public panel still renders successful shell output", async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, "Expected the integration test workspace");
    const extension = vscode.extensions.getExtension<FimodExtensionApi>(EXTENSION_ID);
    assert.ok(extension, `Extension ${EXTENSION_ID} not found`);
    const api = await extension.activate();
    const claymation = api.testing?.claymation;
    assert.ok(claymation, "Claymation testing API is available only in ExtensionMode.Test");

    const claymationPath = path.join(folder.uri.fsPath, "claymation-r4a-shell-success.toml");
    const startedPath = path.join(folder.uri.fsPath, "claymation-r4a-shell-success-started");
    const cancelledPath = path.join(folder.uri.fsPath, "claymation-r4a-shell-success-cancelled");
    const completedPath = path.join(folder.uri.fsPath, "claymation-r4a-shell-success-completed");
    const scriptPath = path.resolve(folder.uri.fsPath, "..", "bin", "slow-command.mjs");
    const command = [process.execPath, scriptPath, startedPath, cancelledPath, completedPath, "20"]
      .map(shellQuote)
      .join(" ");
    const claymationUri = vscode.Uri.file(claymationPath);
    const renderedMessages: ClaymationRenderedMessage[] = [];
    const subscription = claymation.onDidRenderMessage((message) => renderedMessages.push(message));

    try {
      await writeFile(
        claymationPath,
        `version = "1"

[meta]
name = "R4a shell success"

[command]
template = ${JSON.stringify(command)}
timeout_ms = 5000

[layout]
grid = "c"

[layout.panes]
c = { source = "command", title = "Command" }
`,
        "utf8",
      );
      claymation.approveShell(claymationUri, command);

      await vscode.commands.executeCommand("fimod.claymation.open", claymationUri);
      await waitForFile(completedPath);
      await waitForMessage(
        renderedMessages,
        (message) => message.type === "pane" && message.source === "command" && message.text === "completed\n",
      );
      assert.strictEqual(await fileExists(cancelledPath), false);
    } finally {
      subscription.dispose();
      claymation.dispose();
      await Promise.all(
        [claymationPath, startedPath, cancelledPath, completedPath].map((filePath) => rm(filePath, { force: true })),
      );
    }
  });

  test("async run errors leave the public panel non-running with a visible error", async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, "Expected the integration test workspace");
    const extension = vscode.extensions.getExtension<FimodExtensionApi>(EXTENSION_ID);
    assert.ok(extension, `Extension ${EXTENSION_ID} not found`);
    const api = await extension.activate();
    const claymation = api.testing?.claymation;
    assert.ok(claymation, "Claymation testing API is available only in ExtensionMode.Test");

    const claymationPath = path.join(folder.uri.fsPath, "claymation-r4a-async-error.toml");
    const claymationUri = vscode.Uri.file(claymationPath);
    const renderedMessages: ClaymationRenderedMessage[] = [];
    const subscription = claymation.onDidRenderMessage((message) => renderedMessages.push(message));

    try {
      await writeFile(
        claymationPath,
        `version = "1"

[command]
template = "\\u0000"

[layout]
grid = "c"

[layout.panes]
c = { source = "command", title = "Command" }
`,
        "utf8",
      );
      claymation.approveShell(claymationUri, "\u0000");

      await vscode.commands.executeCommand("fimod.claymation.open", claymationUri);
      const errorStatus = await waitForMessage(
        renderedMessages,
        (message) => message.type === "status" && message.status.startsWith("error:"),
      );

      assert.strictEqual(errorStatus.type, "status");
      assert.match(errorStatus.status, /null bytes|argument/i);
      assert.ok(
        !renderedMessages.some(
          (message) =>
            message.type === "status" && message.status === "idle" && message.generation === errorStatus.generation,
        ),
        "The failed run must not return to an idle success status",
      );
    } finally {
      subscription.dispose();
      claymation.dispose();
      await rm(claymationPath, { force: true });
    }
  });

  test("reload errors remain visible without a stderr pane", async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, "Expected the integration test workspace");
    const extension = vscode.extensions.getExtension<FimodExtensionApi>(EXTENSION_ID);
    assert.ok(extension, `Extension ${EXTENSION_ID} not found`);
    const api = await extension.activate();
    const claymation = api.testing?.claymation;
    assert.ok(claymation, "Claymation testing API is available only in ExtensionMode.Test");

    const claymationPath = path.join(folder.uri.fsPath, "claymation-r12-reload-error.toml");
    const previewPath = path.join(folder.uri.fsPath, "claymation-r12-reload-preview.txt");
    const claymationUri = vscode.Uri.file(claymationPath);
    const renderedMessages: ClaymationRenderedMessage[] = [];
    const subscription = claymation.onDidRenderMessage((message) => renderedMessages.push(message));

    try {
      await writeFile(previewPath, "before", "utf8");
      await writeFile(
        claymationPath,
        `version = "1"

[layout]
grid = "v"

[layout.panes]
v = { source = "preview:claymation-r12-reload-preview.txt", title = "Preview" }
`,
        "utf8",
      );
      await vscode.commands.executeCommand("fimod.claymation.open", claymationUri);
      await waitForMessage(renderedMessages, (message) => message.type === "status" && message.status === "idle");
      await writeFile(claymationPath, "version = [", "utf8");
      await claymation.reload();

      const errorStatus = await waitForMessage(
        renderedMessages,
        (message) => message.type === "status" && message.status.startsWith("error:"),
      );
      assert.strictEqual(errorStatus.type, "status");
      assert.match(errorStatus.status, /error:/i);

      const messageCount = renderedMessages.length;
      await writeFile(previewPath, "after", "utf8");
      await new Promise((resolve) => setTimeout(resolve, 350));
      assert.ok(
        !renderedMessages
          .slice(messageCount)
          .some((message) => message.type === "status" && (message.status === "running" || message.status === "idle")),
        "An invalid definition must not rerun its previous preview state",
      );
    } finally {
      subscription.dispose();
      claymation.dispose();
      await Promise.all([claymationPath, previewPath].map((filePath) => rm(filePath, { force: true })));
    }
  });
});

suite("Claymation command variables", () => {
  test("a silent command-variable failure remains visible and never finishes idle", async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, "Expected the integration test workspace");
    const extension = vscode.extensions.getExtension<FimodExtensionApi>(EXTENSION_ID);
    assert.ok(extension, `Extension ${EXTENSION_ID} not found`);
    const api = await extension.activate();
    const claymation = api.testing?.claymation;
    assert.ok(claymation, "Claymation testing API is available only in ExtensionMode.Test");

    const claymationPath = path.join(folder.uri.fsPath, "claymation-command-failure.toml");
    const claymationUri = vscode.Uri.file(claymationPath);
    const command = [process.execPath, "-e", "process.exit(7)"].map(shellQuote).join(" ");
    const renderedMessages: ClaymationRenderedMessage[] = [];
    const subscription = claymation.onDidRenderMessage((message) => renderedMessages.push(message));

    try {
      await writeFile(
        claymationPath,
        `version = "1"

[vars.choice]
type = "command"
command = ${JSON.stringify(command)}

[layout]
grid = "v"

[layout.panes]
v = { source = "vars", title = "Variables" }
`,
        "utf8",
      );
      claymation.approveShell(claymationUri, command);

      await vscode.commands.executeCommand("fimod.claymation.open", claymationUri);
      const failed = await waitForMessage(
        renderedMessages,
        (message) =>
          message.type === "status" && message.status.includes('Command variable "choice" failed with exit code 7.'),
      );
      assert.strictEqual(failed.type, "status");
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.ok(
        !renderedMessages.some(
          (message) =>
            message.type === "status" && message.generation === failed.generation && message.status === "idle",
        ),
        "A failed command variable must not finish the same run as idle",
      );
    } finally {
      subscription.dispose();
      claymation.dispose();
      await rm(claymationPath, { force: true });
    }
  });

  test("a public Refresh click executes the command variable exactly once and reruns dependent panes", async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, "Expected the integration test workspace");
    const extension = vscode.extensions.getExtension<FimodExtensionApi>(EXTENSION_ID);
    assert.ok(extension, `Extension ${EXTENSION_ID} not found`);
    const api = await extension.activate();
    const claymation = api.testing?.claymation;
    assert.ok(claymation, "Claymation testing API is available only in ExtensionMode.Test");

    const optionPaths = Array.from({ length: 6 }, (_, index) =>
      path.join(folder.uri.fsPath, `claymation-r6-option-${index + 1}.txt`),
    );
    const countPath = path.join(folder.uri.fsPath, "claymation-r6-count.txt");
    const otherCountPath = path.join(folder.uri.fsPath, "claymation-r6-other-count.txt");
    const claymationPath = path.join(folder.uri.fsPath, "claymation-r6.toml");
    const scriptPath = path.resolve(folder.uri.fsPath, "..", "bin", "command-variable.mjs");
    const command = [process.execPath, scriptPath, countPath, ...optionPaths].map(shellQuote).join(" ");
    const otherCommand = [process.execPath, scriptPath, otherCountPath, optionPaths[0]].map(shellQuote).join(" ");
    const claymationUri = vscode.Uri.file(claymationPath);
    const source = "preview:{input_file}";
    const renderedMessages: ClaymationRenderedMessage[] = [];
    const subscription = claymation.onDidRenderMessage((message) => renderedMessages.push(message));

    try {
      await Promise.all(optionPaths.map((filePath, index) => writeFile(filePath, `option ${index + 1}`, "utf8")));
      await writeFile(
        claymationPath,
        `version = "1"

[vars.input_file]
type = "command"
command = ${JSON.stringify(command)}

[vars.other]
type = "command"
command = ${JSON.stringify(otherCommand)}

[layout]
grid = "vp"

[layout.panes]
v = { source = "vars", title = "Variables" }
p = { source = "preview:{input_file}", title = "Preview" }
`,
        "utf8",
      );
      claymation.approveShell(claymationUri, command);
      claymation.approveShell(claymationUri, otherCommand);

      await vscode.commands.executeCommand("fimod.claymation.open", claymationUri);
      const baselineCount = await waitForStableExecutionCount(countPath);
      const otherBaselineCount = await waitForStableExecutionCount(otherCountPath);
      assert.ok(baselineCount < optionPaths.length, "The startup reruns exhausted the command-variable fixture");
      const baseline = await waitForMessage(
        renderedMessages,
        (message) => message.type === "pane" && message.source === source && message.text === `option ${baselineCount}`,
      );

      assert.strictEqual(await claymation.clickRefreshCommandVariable("input_file"), true);
      const expectedCount = baselineCount + 1;
      const otherExpectedCount = otherBaselineCount + 1;
      await waitForExecutionCount(countPath, expectedCount);
      await waitForExecutionCount(otherCountPath, otherExpectedCount);
      const refreshed = await waitForMessage(
        renderedMessages,
        (message) => message.type === "pane" && message.source === source && message.text === `option ${expectedCount}`,
      );
      const finalCount = await waitForStableExecutionCount(countPath);
      const otherFinalCount = await waitForStableExecutionCount(otherCountPath);

      assert.strictEqual(finalCount, expectedCount, "The Refresh click executed the command variable more than once");
      assert.strictEqual(
        otherFinalCount,
        otherExpectedCount,
        "The complete run did not refresh another command variable exactly once",
      );
      assert.ok(
        baseline.type === "pane" &&
          refreshed.type === "pane" &&
          typeof baseline.generation === "number" &&
          typeof refreshed.generation === "number" &&
          refreshed.generation > baseline.generation,
        "The refreshed value did not render through a newer run generation",
      );
    } finally {
      subscription.dispose();
      claymation.dispose();
      await Promise.all(
        [...optionPaths, countPath, otherCountPath, claymationPath].map((filePath) => rm(filePath, { force: true })),
      );
    }
  });
});

suite("Claymation bounded previews", () => {
  test("the public panel enforces per-file and aggregate preview budgets and recovers", async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, "Expected the integration test workspace");
    const extension = vscode.extensions.getExtension<FimodExtensionApi>(EXTENSION_ID);
    assert.ok(extension, `Extension ${EXTENSION_ID} not found`);
    const api = await extension.activate();
    const claymation = api.testing?.claymation;
    assert.ok(claymation, "Claymation testing API is available only in ExtensionMode.Test");

    const previewName = "claymation-r4c-preview.txt";
    const secondPreviewName = "claymation-r4c-preview-second.txt";
    const previewPath = path.join(folder.uri.fsPath, previewName);
    const secondPreviewPath = path.join(folder.uri.fsPath, secondPreviewName);
    const claymationPath = path.join(folder.uri.fsPath, "claymation-r4c.toml");
    const claymationUri = vscode.Uri.file(claymationPath);
    const source = `preview:${previewName}`;
    const secondSource = `preview:${secondPreviewName}`;
    const oversizedContent = `${"x".repeat(1024)}must-not-render`;
    const firstWithinLimit = "a".repeat(700);
    const secondInitial = "b".repeat(400);
    const secondWithinBudget = "b".repeat(300);
    const config = vscode.workspace.getConfiguration("fimod.claymation");
    const previousLimit = config.inspect<number>("maxPreviewBytes")?.workspaceValue;
    const renderedMessages: ClaymationRenderedMessage[] = [];
    const subscription = claymation.onDidRenderMessage((message) => renderedMessages.push(message));

    try {
      await config.update("maxPreviewBytes", 1024, vscode.ConfigurationTarget.Workspace);
      await writeFile(previewPath, oversizedContent, "utf8");
      await writeFile(secondPreviewPath, secondInitial, "utf8");
      await writeFile(
        claymationPath,
        `version = "1"

[meta]
name = "R4c bounded preview"

[layout]
grid = "a b"

[layout.panes]
a = { source = ${JSON.stringify(source)}, title = "Preview A" }
b = { source = ${JSON.stringify(secondSource)}, title = "Preview B" }
`,
        "utf8",
      );

      await vscode.commands.executeCommand("fimod.claymation.open", claymationUri);
      // Change events for the files written just above can arrive after the panel
      // opened and start one more identical run: take the run the panel settles on.
      const paneText = (paneSource: string, generation: number) => {
        const pane = renderedMessages.find(
          (message) => message.type === "pane" && message.source === paneSource && message.generation === generation,
        );
        return pane?.type === "pane" ? pane.text : undefined;
      };
      const rejectedGeneration = await waitForSettledRun(
        renderedMessages,
        (generation) =>
          (paneText(source, generation) ?? "").includes("fimod.claymation.maxPreviewBytes") &&
          paneText(secondSource, generation) === secondInitial,
      );
      const rejectedText = paneText(source, rejectedGeneration) ?? "";
      assert.ok(rejectedText.includes(`${Buffer.byteLength(oversizedContent)} bytes`));
      assert.ok(!rejectedText.includes("must-not-render"));

      await writeFile(previewPath, firstWithinLimit, "utf8");
      const aggregateRejected = await waitForMessage(
        renderedMessages,
        (message) =>
          message.type === "pane" &&
          message.source === secondSource &&
          message.text.includes("total Claymation preview budget") &&
          (message.generation ?? -1) > rejectedGeneration,
      );
      assert.strictEqual(aggregateRejected.type, "pane");
      const aggregateGeneration = aggregateRejected.generation ?? -1;
      await waitForMessage(
        renderedMessages,
        (message) =>
          message.type === "pane" &&
          message.source === source &&
          message.text === firstWithinLimit &&
          message.generation === aggregateGeneration,
      );
      await waitForMessage(
        renderedMessages,
        (message) =>
          message.type === "status" && message.status === "idle" && message.generation === aggregateGeneration,
      );

      await writeFile(secondPreviewPath, secondWithinBudget, "utf8");
      const recovered = await waitForMessage(
        renderedMessages,
        (message) =>
          message.type === "pane" &&
          message.source === secondSource &&
          message.text === secondWithinBudget &&
          (message.generation ?? -1) > aggregateGeneration,
      );
      assert.strictEqual(recovered.type, "pane");
    } finally {
      subscription.dispose();
      claymation.dispose();
      await config.update("maxPreviewBytes", previousLimit, vscode.ConfigurationTarget.Workspace);
      await Promise.all(
        [previewPath, secondPreviewPath, claymationPath].map((filePath) => rm(filePath, { force: true })),
      );
    }
  });
});

suite("Claymation standard TOML", () => {
  test("the public command opens table-defined variables with multiline arrays", async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, "Expected the integration test workspace");
    const extension = vscode.extensions.getExtension<FimodExtensionApi>(EXTENSION_ID);
    assert.ok(extension, `Extension ${EXTENSION_ID} not found`);
    const api = await extension.activate();
    const claymation = api.testing?.claymation;
    assert.ok(claymation, "Claymation testing API is available only in ExtensionMode.Test");

    const previewName = "claymation-r5-preview.txt";
    const previewPath = path.join(folder.uri.fsPath, previewName);
    const claymationPath = path.join(folder.uri.fsPath, "claymation-r5.toml");
    const claymationUri = vscode.Uri.file(claymationPath);
    const source = "preview:{__proto__}";
    const renderedMessages: ClaymationRenderedMessage[] = [];
    const subscription = claymation.onDidRenderMessage((message) => renderedMessages.push(message));

    try {
      await writeFile(previewPath, "standard TOML preview", "utf8");
      await writeFile(
        claymationPath,
        `version = "1"

[meta]
name = "R5 standard TOML"

[vars.__proto__]
type = "select"
options = [
  ${JSON.stringify(previewName)},
  "unused.txt",
]
default = ${JSON.stringify(previewName)}

[layout]
grid = "p"

[layout.panes.p]
source = "preview:{__proto__}"
title = "Preview"
`,
        "utf8",
      );

      await vscode.commands.executeCommand("fimod.claymation.open", claymationUri);
      const rendered = await waitForMessage(
        renderedMessages,
        (message) => message.type === "pane" && message.source === source && message.text === "standard TOML preview",
      );
      assert.strictEqual(rendered.type, "pane");
    } finally {
      subscription.dispose();
      claymation.dispose();
      await Promise.all([previewPath, claymationPath].map((filePath) => rm(filePath, { force: true })));
    }
  });
});

suite("Claymation file state isolation", () => {
  test("the public command preserves same-file values and resets values between files", async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, "Expected the integration test workspace");
    const extension = vscode.extensions.getExtension<FimodExtensionApi>(EXTENSION_ID);
    assert.ok(extension, `Extension ${EXTENSION_ID} not found`);
    const api = await extension.activate();
    const claymation = api.testing?.claymation;
    assert.ok(claymation, "Claymation testing API is available only in ExtensionMode.Test");

    const firstInitialName = "claymation-r7-first-initial.txt";
    const firstUpdatedName = "claymation-r7-first-updated.txt";
    const secondName = "claymation-r7-second.txt";
    const firstPath = path.join(folder.uri.fsPath, "claymation-r7-first.toml");
    const secondPath = path.join(folder.uri.fsPath, "claymation-r7-second.toml");
    const firstUri = vscode.Uri.file(firstPath);
    const secondUri = vscode.Uri.file(secondPath);
    const source = "preview:{shared_file}";
    const renderedMessages: ClaymationRenderedMessage[] = [];
    const subscription = claymation.onDidRenderMessage((message) => renderedMessages.push(message));
    let blockedLoad: ReturnType<typeof claymation.blockNextLoad> | undefined;
    const claymationText = (name: string, defaultFile: string) => `version = "1"

[meta]
name = ${JSON.stringify(name)}

[vars]
shared_file = { type = "filepicker", default = ${JSON.stringify(defaultFile)} }

[layout]
grid = "p"

[layout.panes]
p = { source = ${JSON.stringify(source)}, title = "Preview" }
`;

    const waitForPreview = async (text: string, afterGeneration = -1) => {
      const rendered = await waitForMessage(
        renderedMessages,
        (message) =>
          message.type === "pane" &&
          message.source === source &&
          message.text === text &&
          (message.generation ?? -1) > afterGeneration,
      );
      assert.strictEqual(rendered.type, "pane");
      const generation = rendered.generation ?? -1;
      await waitForMessage(
        renderedMessages,
        (message) => message.type === "status" && message.status === "idle" && message.generation === generation,
      );
      return generation;
    };

    try {
      await Promise.all([
        writeFile(path.join(folder.uri.fsPath, firstInitialName), "first initial", "utf8"),
        writeFile(path.join(folder.uri.fsPath, firstUpdatedName), "first updated", "utf8"),
        writeFile(path.join(folder.uri.fsPath, secondName), "second", "utf8"),
        writeFile(firstPath, claymationText("R7 first", firstInitialName), "utf8"),
        writeFile(secondPath, claymationText("R7 second", secondName), "utf8"),
      ]);

      await vscode.commands.executeCommand("fimod.claymation.open", firstUri);
      const initialGeneration = await waitForPreview("first initial");

      await writeFile(firstPath, claymationText("R7 first updated", firstUpdatedName), "utf8");
      const reloadGeneration = await waitForPreview("first initial", initialGeneration);

      blockedLoad = claymation.blockNextLoad(secondUri);
      const openingSecond = vscode.commands.executeCommand("fimod.claymation.open", secondUri);
      await blockedLoad.reached;
      await claymation.reload();
      blockedLoad.release();
      blockedLoad = undefined;
      await openingSecond;
      const secondGeneration = await waitForPreview("second", reloadGeneration);

      await vscode.commands.executeCommand("fimod.claymation.open", firstUri);
      await waitForPreview("first updated", secondGeneration);
    } finally {
      blockedLoad?.release();
      subscription.dispose();
      claymation.dispose();
      await Promise.all(
        [firstInitialName, firstUpdatedName, secondName, firstPath, secondPath].map((filePath) =>
          rm(path.isAbsolute(filePath) ? filePath : path.join(folder.uri.fsPath, filePath), { force: true }),
        ),
      );
    }
  });
});
