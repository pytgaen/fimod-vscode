import * as assert from "assert";
import * as fs from "node:fs";
import * as path from "node:path";

interface ManifestMenuEntry {
  command: string;
  when?: string;
}

function readManifest(): { contributes: { menus: Record<string, ManifestMenuEntry[]> } } {
  const manifestPath = path.resolve(__dirname, "../../../package.json");
  return JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as {
    contributes: { menus: Record<string, ManifestMenuEntry[]> };
  };
}

suite("extension manifest menus", () => {
  test("exposes mold detail from both registry and workspace mold tree items", () => {
    const menu = readManifest().contributes.menus["view/item/context"];

    assert.ok(
      menu.some(
        (entry) =>
          entry.command === "fimod.moldShowDetail" &&
          entry.when === "view == fimod.registryExplorer && viewItem == registryMold",
      ),
      "registry mold detail menu entry should be contributed",
    );
    assert.ok(
      menu.some(
        (entry) =>
          entry.command === "fimod.moldShowDetail" &&
          entry.when === "view == fimod.localMolds && viewItem == localMold",
      ),
      "workspace mold detail menu entry should be contributed",
    );
  });
});
