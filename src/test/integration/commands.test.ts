import * as assert from "assert";
import * as vscode from "vscode";
import { resolveMoldDetailRef } from "../../moldDetailRef.js";
import type { LocalMoldNode } from "../../localMoldsTree.js";
import type { RegistryNode } from "../../registryTree.js";

suite("resolveMoldDetailRef", () => {
  test("resolves local mold tree nodes to localPath refs", () => {
    const node: LocalMoldNode = {
      name: "upper",
      uri: vscode.Uri.file("/workspace/molds/upper.py"),
      relativePath: "molds/upper.py",
      description: "Uppercase values.",
    };

    assert.deepStrictEqual(resolveMoldDetailRef(node), {
      name: "upper",
      localPath: "/workspace/molds/upper.py",
    });
  });

  test("resolves registry mold nodes to registry refs", () => {
    const node: RegistryNode = {
      kind: "mold",
      sourceName: "team",
      mold: { name: "cleanup", description: "Clean data", registry: "published", priority: "0" },
    };

    assert.deepStrictEqual(resolveMoldDetailRef(node), {
      name: "cleanup",
      registry: "published",
    });
  });

  test("uses source name when a registry mold has no embedded registry", () => {
    const node = {
      kind: "mold",
      sourceName: "workspace-registry",
      mold: { name: "normalize", description: "Normalize rows", priority: "0" },
    } as unknown as RegistryNode;

    assert.deepStrictEqual(resolveMoldDetailRef(node), {
      name: "normalize",
      registry: "workspace-registry",
    });
  });

  test("ignores registry source nodes", () => {
    const node: RegistryNode = {
      kind: "source",
      source: { name: "team", kind: "git", location: "/repo", priority: 0 },
    };

    assert.strictEqual(resolveMoldDetailRef(node), undefined);
  });
});
