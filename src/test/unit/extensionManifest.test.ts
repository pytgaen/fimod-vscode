import * as assert from "assert";
import * as fs from "node:fs";
import * as path from "node:path";

interface ManifestCommand {
  command: string;
  title: string;
  category?: string;
}

interface ManifestMenuEntry {
  command?: string;
  submenu?: string;
  when?: string;
  group?: string;
}

interface ManifestSetting {
  type: string;
  default: unknown;
  minimum?: number;
  maximum?: number;
  description?: string;
}

interface ManifestConfiguration {
  title: string;
  properties: Record<string, ManifestSetting>;
}

interface Manifest {
  contributes: {
    commands: ManifestCommand[];
    menus: Record<string, ManifestMenuEntry[]>;
    configuration: ManifestConfiguration | ManifestConfiguration[];
    keybindings: { command: string; key: string; mac?: string; when?: string }[];
  };
}

const root = path.resolve(__dirname, "../../..");

function readManifest(): Manifest {
  return JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf-8")) as Manifest;
}

function configurations(manifest: Manifest): ManifestConfiguration[] {
  return Array.isArray(manifest.contributes.configuration)
    ? manifest.contributes.configuration
    : [manifest.contributes.configuration];
}

function settings(manifest: Manifest): Record<string, ManifestSetting> {
  return Object.assign({}, ...configurations(manifest).map((configuration) => configuration.properties));
}

suite("extension manifest ergonomics", () => {
  test("uses concise command labels under the Fimod category", () => {
    for (const command of readManifest().contributes.commands) {
      assert.strictEqual(command.category, "Fimod", `${command.command} should use the Fimod category`);
      assert.ok(!command.title.startsWith("Fimod:"), `${command.command} should use a concise menu title`);
    }
  });

  test("keeps context-only commands out of the command palette", () => {
    const hidden = new Set(
      readManifest()
        .contributes.menus.commandPalette.filter((entry) => entry.when === "false")
        .map((entry) => entry.command),
    );
    const contextOnly = [
      "fimod.registryRemoveSource",
      "fimod.registrySetPriority",
      "fimod.registryShowSource",
      "fimod.moldOpen",
      "fimod.moldRun",
      "fimod.moldTest",
      "fimod.moldShowDetail",
      "fimod.moldSetTestsDir",
    ];

    for (const command of contextOnly) {
      assert.ok(hidden.has(command), `${command} should only be exposed where it has a selected item`);
    }
  });

  test("binds Shape to a shortcut that VS Code does not use by default", () => {
    // Ctrl+Shift+M opens the Problems panel; Ctrl+Alt+M is free in VS Code's defaults.
    const shapeKeys = readManifest().contributes.keybindings.filter((binding) => binding.command === "fimod.shape");
    assert.deepStrictEqual(
      shapeKeys.map(({ key, mac }) => ({ key, mac })),
      [{ key: "ctrl+alt+m", mac: "cmd+alt+m" }],
    );
  });

  test("offers Shape preview decisions only while a preview is open", () => {
    const manifest = readManifest();
    const when = "fimod.shapePreviewActive && resourceScheme == fimod-preview";
    const convertWhen = "fimod.shapePreviewActive && fimod.shapePreviewConverts && resourceScheme == fimod-preview";
    assert.deepStrictEqual(
      manifest.contributes.menus["editor/title"].map((entry) => [entry.command, entry.when]),
      [
        ["fimod.shapeApply", when],
        ["fimod.shapeSaveToNewFile", convertWhen],
        ["fimod.shapeDiscard", when],
      ],
    );
    assert.ok(
      manifest.contributes.menus.commandPalette.some(
        (entry) =>
          entry.command === "fimod.shapeSaveToNewFile" &&
          entry.when === "fimod.shapePreviewActive && fimod.shapePreviewConverts",
      ),
      "Save to New File should only appear in the Command Palette while a converting preview is open",
    );
    for (const command of ["fimod.shapeApply", "fimod.shapeDiscard"]) {
      assert.ok(
        manifest.contributes.menus.commandPalette.some(
          (entry) => entry.command === command && entry.when === "fimod.shapePreviewActive",
        ),
        `${command} should only appear in the Command Palette during a preview`,
      );
    }
  });

  test("keeps editor and explorer menus focused on public file workflows", () => {
    const menus = readManifest().contributes.menus;
    assert.deepStrictEqual(
      menus["fimod.editorSubmenu"].filter((entry) => !entry.when).map((entry) => entry.command),
      ["fimod.shape", "fimod.playground"],
    );
    assert.deepStrictEqual(
      menus["fimod.explorerSubmenu"].filter((entry) => !entry.when).map((entry) => entry.command),
      ["fimod.shape", "fimod.playground"],
    );
    assert.strictEqual(menus["explorer/context"][0].when, "resourceScheme == file && !explorerResourceIsFolder");
  });

  test("keeps tree actions focused and destructive actions out of inline controls", () => {
    const menus = readManifest().contributes.menus;
    const itemActions = menus["view/item/context"];
    const removeSource = itemActions.find((entry) => entry.command === "fimod.registryRemoveSource");

    assert.ok(!itemActions.some((entry) => entry.command === "fimod.moldShowDetail"));
    assert.strictEqual(removeSource?.group, "9_danger@1");
    assert.ok(!menus["view/title"].some((entry) => entry.command === "fimod.registrySetup"));
  });

  test("keeps the internal workflow hidden until explicitly enabled", () => {
    const manifest = readManifest();
    const activation = "config.fimod.claymation.enabled";
    const tomlActivation = `${activation} && resourceExtname == .toml`;
    assert.ok(manifest.contributes.commands.some((command) => command.command === "fimod.claymation.open"));
    assert.ok(
      manifest.contributes.menus.commandPalette.some(
        (entry) => entry.command === "fimod.claymation.open" && entry.when === activation,
      ),
    );
    for (const menu of ["fimod.editorSubmenu", "fimod.explorerSubmenu"]) {
      assert.ok(
        manifest.contributes.menus[menu].some(
          (entry) => entry.command === "fimod.claymation.open" && entry.when === tomlActivation,
        ),
        `${menu} should reveal Claymation only for TOML files after explicit activation`,
      );
    }
    assert.deepStrictEqual(settings(manifest)["fimod.claymation.enabled"], {
      type: "boolean",
      default: false,
      description: "Enable the internal Claymation prototype in Fimod menus and the Command Palette.",
    });

    for (const file of ["README.md", "docs/usage.md"]) {
      assert.ok(
        !/claymation/i.test(fs.readFileSync(path.join(root, file), "utf-8")),
        `${file} should stay public-only`,
      );
    }
    assert.match(fs.readFileSync(path.join(root, ".vscodeignore"), "utf-8"), /^examples\/\*\*$/m);
  });
});

suite("extension manifest settings", () => {
  test("groups common settings separately from advanced limits", () => {
    assert.deepStrictEqual(
      configurations(readManifest()).map((configuration) => configuration.title),
      ["Fimod: General", "Fimod: Shape", "Fimod: Molds", "Fimod: Advanced", "Fimod: Experimental"],
    );
  });

  test("contributes safe configurable HTTP and binary limits", () => {
    const properties = settings(readManifest());
    assert.deepStrictEqual(properties["fimod.http.timeoutMs"], {
      type: "integer",
      default: 30_000,
      minimum: 1_000,
      maximum: 600_000,
      description: "Maximum network inactivity in milliseconds while connecting or receiving an HTTP response.",
    });
    assert.strictEqual(properties["fimod.http.maxResponseBytes"].default, 10 * 1024 * 1024);
    assert.strictEqual(properties["fimod.binary.maxDownloadBytes"].default, 256 * 1024 * 1024);
    assert.strictEqual(properties["fimod.claymation.maxPreviewBytes"].default, 1024 * 1024);
  });
});
