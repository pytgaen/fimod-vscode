import type { LocalMoldNode } from "./localMoldsTree.js";
import type { RegistryNode } from "./registryTree.js";

export type MoldDetailCommandArg =
  | { name: string; registry?: string; localPath?: string }
  | LocalMoldNode
  | RegistryNode;

export function resolveMoldDetailRef(
  arg: MoldDetailCommandArg | undefined,
): { name: string; registry?: string; localPath?: string } | undefined {
  if (!arg) return undefined;

  if ("kind" in arg) {
    if (arg.kind !== "mold") return undefined;
    return {
      name: arg.mold.name,
      registry: arg.mold.registry ?? arg.sourceName,
    };
  }

  if ("uri" in arg) {
    return {
      name: arg.name,
      localPath: arg.uri.fsPath,
    };
  }

  return arg;
}
