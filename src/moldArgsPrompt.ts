import * as vscode from "vscode";
import type { PickResult } from "./moldPicker.js";
import { showMoldFile, showMoldRef, type MoldArg } from "./registry.js";

const ARG_VALUES_KEY = "fimod.shape.argValues";

/** Last values entered per mold, keyed by mold reference or file path. */
type StoredArgValues = Record<string, Record<string, string>>;

let memory: vscode.Memento | undefined;

export function initMoldArgMemory(globalState: vscode.Memento): void {
  memory = globalState;
}

export interface ArgQuestion {
  arg: MoldArg;
  index: number;
  total: number;
  moldLabel: string;
  remembered?: string;
}

/** Ask for one argument value. `undefined` cancels the whole run; an empty string skips the argument. */
export type AskArg = (question: ArgQuestion) => Promise<string | undefined>;

export interface PromptMoldArgsOptions {
  ask?: AskArg;
  loadArgs?: (choice: PickResult["choice"]) => Promise<MoldArg[]>;
  memento?: vscode.Memento;
}

function isRequired(arg: MoldArg): boolean {
  return arg.type !== undefined && arg.optional === false && arg.default === undefined;
}

export function describeArg(arg: MoldArg): string {
  const parts: string[] = [];
  if (arg.type) parts.push(arg.type);
  parts.push(isRequired(arg) ? "required" : "optional");
  if (arg.default !== undefined) parts.push(`default ${arg.default}`);
  return parts.join(", ");
}

const askWithInputBox: AskArg = async ({ arg, index, total, moldLabel, remembered }) =>
  await vscode.window.showInputBox({
    title: `Fimod: Shape · ${moldLabel} · argument ${index + 1}/${total}`,
    prompt: arg.description ? `${arg.name} — ${arg.description}` : arg.name,
    placeHolder: isRequired(arg) ? describeArg(arg) : `${describeArg(arg)} — leave empty to skip`,
    value: remembered ?? "",
    ignoreFocusOut: true,
    validateInput: (value) => (isRequired(arg) && !value ? `${arg.name} is required (${arg.type})` : undefined),
  });

/** Arguments declared by the chosen mold, as reported by `fimod mold show`. */
export async function loadMoldArgs(choice: PickResult["choice"]): Promise<MoldArg[]> {
  if (choice.type === "localMold") return (await showMoldFile(choice.path))?.args ?? [];
  if (choice.type === "mold") return (await showMoldRef(choice.name))?.args ?? [];
  return [];
}

/**
 * Ask for the arguments the chosen mold declares and return them as `name=value`
 * pairs for `--arg`. Returns `undefined` when the user cancels. Values are not
 * validated here: fimod checks types and reports its own error.
 */
export async function promptMoldArgs(
  choice: PickResult["choice"],
  options: PromptMoldArgsOptions = {},
): Promise<string[] | undefined> {
  if (choice.type !== "mold" && choice.type !== "localMold") return [];
  const declared = await (options.loadArgs ?? loadMoldArgs)(choice);
  if (declared.length === 0) return [];

  const ask = options.ask ?? askWithInputBox;
  const store = options.memento ?? memory;
  const key = choice.type === "localMold" ? choice.path : choice.name;
  const stored = store?.get<StoredArgValues>(ARG_VALUES_KEY, {}) ?? {};
  const remembered = stored[key] ?? {};

  const pairs: string[] = [];
  const entered: Record<string, string> = {};
  for (const [index, arg] of declared.entries()) {
    const value = await ask({
      arg,
      index,
      total: declared.length,
      moldLabel: choice.name,
      remembered: remembered[arg.name],
    });
    if (value === undefined) return undefined;
    if (value === "") continue;
    pairs.push(`${arg.name}=${value}`);
    entered[arg.name] = value;
  }

  await store?.update(ARG_VALUES_KEY, { ...stored, [key]: entered });
  return pairs;
}
