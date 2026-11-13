import * as vscode from "vscode";
import { listMolds, MoldItem } from "./fimod.js";
import { FORMATS } from "./format.js";
import type { LocalMoldNode } from "./localMoldsTree.js";
import { qualifyRegistryMoldRef } from "./util.js";

interface ChoiceQuickPickItem extends vscode.QuickPickItem {
  choice?: PickResult["choice"];
  action?: "formats" | "preview";
}

export interface PickMoldOrExpressionOptions {
  includeInlineScript?: boolean;
  inlineScriptActive?: boolean;
  placeholder?: string;
  showShapeOptions?: boolean;
  title?: string;
}

interface ShapeFormatSelection {
  inputFormat?: string;
  outputFormat?: string;
}

function iconForChoice(choice: PickResult["choice"]): string {
  switch (choice.type) {
    case "mold":
      return "$(package)";
    case "localMold":
      return "$(file-code)";
    case "expression":
      return "$(symbol-method)";
    case "inlineScript":
      return "$(code)";
  }
}

function choiceLabel(choice: PickResult["choice"]): string {
  const text =
    choice.type === "expression" ? choice.expr : choice.type === "inlineScript" ? "Inline script" : choice.name;
  return `${iconForChoice(choice)} ${text}`;
}

function choiceDescription(choice: PickResult["choice"], fallback?: string): string {
  switch (choice.type) {
    case "mold":
      return fallback ? `registry mold · ${fallback}` : "registry mold";
    case "localMold":
      return "workspace mold";
    case "expression":
      return "inline expression (-e)";
    case "inlineScript":
      return "edit in Playground";
  }
}

/**
 * CLI references for registry molds. A name exposed by several registries is
 * qualified as `@registry/name`, so each entry runs the mold it shows.
 */
export function registryMoldRefs(molds: MoldItem[]): string[] {
  const counts = new Map<string, number>();
  for (const m of molds) counts.set(m.name, (counts.get(m.name) ?? 0) + 1);
  return molds.map((m) =>
    (counts.get(m.name) ?? 0) > 1 && m.registry ? qualifyRegistryMoldRef(m.name, m.registry) : `@${m.name}`,
  );
}

function moldsToQuickPickItems(molds: MoldItem[]): ChoiceQuickPickItem[] {
  const refs = registryMoldRefs(molds);
  return molds.map((m, index) => {
    const choice: PickResult["choice"] = { type: "mold", name: refs[index] };
    return {
      label: choiceLabel(choice),
      description: choiceDescription(choice, m.registry),
      detail: m.description || undefined,
      choice,
    };
  });
}

export interface PickResult {
  choice:
    | { type: "mold"; name: string }
    | { type: "localMold"; name: string; path: string }
    | { type: "expression"; expr: string }
    | { type: "inlineScript" };
  preview: boolean;
  chooseFormats: boolean;
  inputFormat?: string;
  outputFormat?: string;
}

const HISTORY_KEY = "fimod.shapeHistory";

interface HistoryEntry {
  label: string;
  type: "mold" | "localMold" | "expression";
  path?: string;
}

const history: HistoryEntry[] = [];

function maxHistory(): number {
  return vscode.workspace.getConfiguration("fimod.shape").get<number>("historySize", 3);
}
let state: vscode.Memento | undefined;

export function initHistory(globalState: vscode.Memento): void {
  state = globalState;
  const saved = globalState.get<(HistoryEntry | string)[]>(HISTORY_KEY, []);
  for (const entry of saved.slice(0, maxHistory())) {
    if (typeof entry === "string") {
      // migrate old string-only entries
      history.push({ label: entry, type: entry.startsWith("@") ? "mold" : "expression" });
    } else {
      history.push(entry);
    }
  }
}

function pushHistory(entry: HistoryEntry): void {
  const idx = history.findIndex((h) => h.label === entry.label && h.type === entry.type);
  if (idx !== -1) {
    history.splice(idx, 1);
  }
  history.unshift(entry);
  const max = maxHistory();
  if (history.length > max) {
    history.length = max;
  }
  state?.update(HISTORY_KEY, [...history]);
}

/** Record a choice in the Shape history, as if picked by the user. */
export function rememberChoice(choice: PickResult["choice"]): void {
  if (choice.type === "inlineScript") {
    return;
  }
  const historyLabel = choice.type === "expression" ? choice.expr : choice.name;
  pushHistory({
    label: historyLabel,
    type: choice.type,
    path: choice.type === "localMold" ? choice.path : undefined,
  });
}

function historyDescription(type: PickResult["choice"]["type"]): string {
  switch (type) {
    case "mold":
      return "mold";
    case "localMold":
      return "workspace mold";
    case "expression":
      return "inline expression (-e)";
    case "inlineScript":
      return "edit in Playground";
  }
}

function findLocalMold(label: string, localMolds?: LocalMoldNode[]): LocalMoldNode | undefined {
  if (!localMolds) return undefined;
  const exact = localMolds.find((m) => m.relativePath === label || m.uri.fsPath === label);
  if (exact) return exact;

  const byName = localMolds.filter(
    (m) => m.relativePath.endsWith("/" + label) || m.name === label.replace(/\.py$/, ""),
  );
  return byName.length === 1 ? byName[0] : undefined;
}

function historyChoice(h: HistoryEntry, localMolds?: LocalMoldNode[]): PickResult["choice"] | undefined {
  if (h.type === "mold") {
    return { type: "mold", name: h.label };
  }
  if (h.type === "localMold") {
    const local = findLocalMold(h.label, localMolds);
    const path = local?.uri.fsPath ?? h.path;
    return path ? { type: "localMold", name: local?.relativePath ?? h.label, path } : undefined;
  }

  const local = findLocalMold(h.label, localMolds);
  if (local) {
    return { type: "localMold", name: local.relativePath, path: local.uri.fsPath };
  }
  return { type: "expression", expr: h.label };
}

const EDIT_EXPRESSION_BUTTON: vscode.QuickInputButton = {
  iconPath: new vscode.ThemeIcon("edit"),
  tooltip: "Edit this expression before running it",
};

function historyItems(localMolds?: LocalMoldNode[], editableExpressions = false): ChoiceQuickPickItem[] {
  if (history.length === 0) {
    return [];
  }
  const items: ChoiceQuickPickItem[] = [];
  for (const h of history) {
    const choice = historyChoice(h, localMolds);
    if (!choice) {
      continue;
    }
    const item: ChoiceQuickPickItem = {
      label: choiceLabel(choice),
      description: historyDescription(choice.type),
      choice,
      ...(editableExpressions && choice.type === "expression" ? { buttons: [EDIT_EXPRESSION_BUTTON] } : {}),
    };
    items.push(item);
  }
  if (items.length === 0) {
    return [];
  }
  return [
    { label: "Recent", kind: vscode.QuickPickItemKind.Separator },
    ...items,
    { label: "", kind: vscode.QuickPickItemKind.Separator },
  ];
}

function localMoldItems(localMolds?: LocalMoldNode[]): ChoiceQuickPickItem[] {
  return localMolds && localMolds.length > 0
    ? [
        { label: "Workspace Molds", kind: vscode.QuickPickItemKind.Separator },
        ...localMolds.map((m) => {
          const choice: PickResult["choice"] = { type: "localMold", name: m.relativePath, path: m.uri.fsPath };
          return {
            label: choiceLabel(choice),
            description: choiceDescription(choice),
            detail: m.description || m.uri.fsPath,
            choice,
          };
        }),
        { label: "", kind: vscode.QuickPickItemKind.Separator },
      ]
    : [];
}

function registryMoldItems(molds: MoldItem[]): ChoiceQuickPickItem[] {
  const moldItems = moldsToQuickPickItems(molds);
  return moldItems.length > 0
    ? [{ label: "Registry Molds", kind: vscode.QuickPickItemKind.Separator }, ...moldItems]
    : moldItems;
}

function expressionItem(value: string): ChoiceQuickPickItem {
  const choice: PickResult["choice"] = { type: "expression", expr: value };
  return {
    label: `$(terminal) Use expression: ${value}`,
    description: choiceDescription(choice),
    alwaysShow: true,
    choice,
  };
}

export function inlineScriptItems(options: PickMoldOrExpressionOptions): ChoiceQuickPickItem[] {
  if (!options.includeInlineScript) {
    return [];
  }
  const choice: PickResult["choice"] = { type: "inlineScript" };
  return [
    { label: "Transform Source", kind: vscode.QuickPickItemKind.Separator },
    {
      label: choiceLabel(choice),
      description: options.inlineScriptActive ? "current" : choiceDescription(choice),
      detail: "Use the inline script editor in this Playground.",
      alwaysShow: true,
      choice,
    },
    { label: "", kind: vscode.QuickPickItemKind.Separator },
  ];
}

function formatLabel(format: ShapeFormatSelection, detectedFormat?: string): string {
  if (!format.inputFormat && !format.outputFormat) {
    const detected = detectedFormat ?? "?";
    return `auto (${detected} -> ${detected})`;
  }
  const input = format.inputFormat ?? "auto";
  const output = format.outputFormat ?? "auto";
  return `${input} -> ${output}`;
}

function optionItems(
  previewEnabled: boolean,
  format: ShapeFormatSelection,
  detectedFormat?: string,
): ChoiceQuickPickItem[] {
  return [
    { label: "Options", kind: vscode.QuickPickItemKind.Separator },
    {
      label: `$(symbol-file) Formats: ${formatLabel(format, detectedFormat)}`,
      description: "change input/output formats",
      action: "formats",
      alwaysShow: true,
    },
    {
      label: previewEnabled ? "$(eye) Preview: on" : "$(eye-closed) Preview: off",
      description: "toggle diff preview before applying",
      action: "preview",
      alwaysShow: true,
    },
  ];
}

const PREVIEW_ON: vscode.QuickInputButton = {
  iconPath: new vscode.ThemeIcon("eye"),
  tooltip: "Preview diff before applying (on)",
};
const PREVIEW_OFF: vscode.QuickInputButton = {
  iconPath: new vscode.ThemeIcon("eye-closed"),
  tooltip: "Preview diff before applying (off)",
};
const FORMATS_ON: vscode.QuickInputButton = {
  iconPath: new vscode.ThemeIcon("notebook-open-as-text"),
  tooltip: "Choose input/output formats (on)",
};
const FORMATS_OFF: vscode.QuickInputButton = {
  iconPath: new vscode.ThemeIcon("symbol-file"),
  tooltip: "Choose input/output formats (off — auto-detect)",
};

export async function pickMoldOrExpression(
  localMolds?: LocalMoldNode[],
  detectedFormat?: string,
  options: PickMoldOrExpressionOptions = {},
): Promise<PickResult | undefined> {
  const config = vscode.workspace.getConfiguration("fimod.shape");
  const showShapeOptions = options.showShapeOptions ?? true;
  let previewEnabled = config.get<boolean>("preview", true);
  let chooseFormatsEnabled = config.get<string>("formatDetection", "auto") === "manual";

  function getButtons(): vscode.QuickInputButton[] {
    if (!showShapeOptions) {
      return [];
    }
    return [previewEnabled ? PREVIEW_ON : PREVIEW_OFF, chooseFormatsEnabled ? FORMATS_ON : FORMATS_OFF];
  }

  function getTitle(): string | undefined {
    if (!showShapeOptions) {
      return options.title;
    }
    const parts: string[] = [];
    parts.push(previewEnabled ? "Preview on" : "Preview off");
    parts.push(chooseFormatsEnabled ? "Formats custom" : `Formats auto (${detectedFormat ?? "?"})`);
    return parts.join("  ·  ");
  }

  const molds = await listMolds();
  const inlineItems = inlineScriptItems(options);
  const localItems = localMoldItems(localMolds);
  const registryItems = registryMoldItems(molds);

  return new Promise((resolve) => {
    let resolved = false;
    const qp = vscode.window.createQuickPick();
    qp.placeholder = options.placeholder ?? "Select a mold, or type a Python expression";
    qp.matchOnDescription = true;
    qp.matchOnDetail = true;
    const defaultItems = [...inlineItems, ...historyItems(localMolds), ...localItems, ...registryItems];
    qp.items = defaultItems;
    qp.buttons = getButtons();
    qp.title = getTitle();

    qp.onDidTriggerButton((button) => {
      if (button === PREVIEW_ON || button === PREVIEW_OFF) {
        previewEnabled = !previewEnabled;
      } else if (button === FORMATS_ON || button === FORMATS_OFF) {
        chooseFormatsEnabled = !chooseFormatsEnabled;
      }
      qp.buttons = getButtons();
      qp.title = getTitle();
    });

    qp.onDidChangeValue((value) => {
      const trimmed = value.trim();
      if (!trimmed || trimmed.startsWith("@")) {
        qp.items = defaultItems;
      } else {
        const exprItem = expressionItem(trimmed);
        qp.items = [
          exprItem,
          { label: "", kind: vscode.QuickPickItemKind.Separator },
          ...inlineItems,
          ...localItems,
          ...registryItems,
        ];
        qp.activeItems = [exprItem];
      }
    });

    qp.onDidAccept(() => {
      const selected = qp.activeItems[0];
      const value = qp.value.trim();

      let choice: PickResult["choice"] | undefined;

      choice = (selected as ChoiceQuickPickItem | undefined)?.choice;
      if (!choice && selected) {
        const selectedLabel = selected.label.replace(/^\$\([^)]+\)\s*/, "");
        if (selectedLabel.startsWith("@")) {
          choice = { type: "mold", name: selectedLabel };
        }
      }
      if (!choice && value && !value.startsWith("@")) {
        choice = { type: "expression", expr: value };
      } else if (!choice && value.startsWith("@")) {
        choice = { type: "mold", name: value };
      }

      if (choice) {
        rememberChoice(choice);
        resolved = true;
        qp.dispose();
        resolve({ choice, preview: previewEnabled, chooseFormats: chooseFormatsEnabled });
      }
    });

    qp.onDidHide(() => {
      qp.dispose();
      if (!resolved) {
        resolve(undefined);
      }
    });

    qp.show();
  });
}

type MaybePromise<T> = T | Promise<T>;

interface PickChoiceOutcome {
  item: ChoiceQuickPickItem;
  /** Text typed in the picker when the item was accepted. */
  value: string;
}

/**
 * Show the mold/expression picker immediately and fill in workspace and registry
 * molds when they arrive. Recent choices come first so Enter repeats the last one;
 * option items come last.
 */
async function pickChoiceFromItems(options: {
  title: string;
  placeholder: string;
  optionItems?: ChoiceQuickPickItem[];
  localMolds?: MaybePromise<LocalMoldNode[] | undefined>;
  molds: MaybePromise<MoldItem[]>;
  initialValue?: string;
}): Promise<PickChoiceOutcome | undefined> {
  const optionList = options.optionItems ?? [];
  let localMolds: LocalMoldNode[] | undefined;
  let molds: MoldItem[] = [];

  return await new Promise((resolve) => {
    let resolved = false;
    const qp = vscode.window.createQuickPick<ChoiceQuickPickItem>();
    qp.placeholder = options.placeholder;
    qp.matchOnDescription = true;
    qp.matchOnDetail = true;
    qp.title = options.title;

    const render = (): void => {
      const trimmed = qp.value.trim();
      const sources = [...localMoldItems(localMolds), ...registryMoldItems(molds)];
      if (!trimmed || trimmed.startsWith("@")) {
        qp.items = [...historyItems(localMolds, true), ...sources, ...optionList];
        return;
      }
      const exprItem = expressionItem(trimmed);
      qp.items = [exprItem, { label: "", kind: vscode.QuickPickItemKind.Separator }, ...sources, ...optionList];
      qp.activeItems = [exprItem];
    };

    qp.onDidChangeValue(render);

    // ✎ on a recent expression puts it in the input so it can be fixed before running.
    qp.onDidTriggerItemButton(({ item }) => {
      if (item.choice?.type !== "expression") return;
      qp.value = item.choice.expr;
      render();
    });

    qp.onDidAccept(() => {
      const selected = qp.activeItems[0];
      const value = qp.value.trim();
      let item = selected;

      if (!item?.choice && !item?.action && value) {
        item = value.startsWith("@") ? { label: value, choice: { type: "mold", name: value } } : expressionItem(value);
      }

      if (item?.choice || item?.action) {
        resolved = true;
        qp.dispose();
        resolve({ item, value: qp.value });
      }
    });

    qp.onDidHide(() => {
      qp.dispose();
      if (!resolved) {
        resolve(undefined);
      }
    });

    qp.value = options.initialValue ?? "";
    render();
    qp.busy = true;
    qp.show();

    void Promise.all([
      Promise.resolve(options.localMolds).catch(() => undefined),
      Promise.resolve(options.molds).catch(() => [] as MoldItem[]),
    ]).then(([loadedLocal, loadedMolds]) => {
      if (resolved) return;
      localMolds = loadedLocal;
      molds = loadedMolds;
      qp.busy = false;
      render();
    });
  });
}

async function pickShapeFormats(
  detectedFormat?: string,
  current: ShapeFormatSelection = {},
): Promise<ShapeFormatSelection | undefined> {
  const items: (vscode.QuickPickItem & { format?: ShapeFormatSelection; custom?: boolean })[] = [
    {
      label: "$(symbol-file) Auto-detect",
      description: formatLabel({}, detectedFormat),
      detail: "Use fimod's normal input/output format inference.",
      format: {},
      picked: !current.inputFormat && !current.outputFormat,
    },
    { label: "Output Format", kind: vscode.QuickPickItemKind.Separator },
    ...FORMATS.map((outputFormat) => ({
      label: outputFormat,
      description: `${detectedFormat ?? "auto"} -> ${outputFormat}`,
      format: { outputFormat },
      picked: !current.inputFormat && current.outputFormat === outputFormat,
    })),
    { label: "", kind: vscode.QuickPickItemKind.Separator },
    {
      label: "$(settings-gear) Custom input/output...",
      description: "choose both input and output format",
      custom: true,
      alwaysShow: true,
    },
  ];

  const picked = await vscode.window.showQuickPick(items, {
    title: "Fimod: Shape Formats",
    placeHolder: "Choose input/output formats",
    matchOnDescription: true,
  });
  if (!picked) return undefined;

  if (!picked.custom) {
    return picked.format ?? {};
  }

  const inputPick = await vscode.window.showQuickPick(
    FORMATS.map((label) => ({ label })),
    {
      title: "Fimod: Shape Formats",
      placeHolder: "Input format",
    },
  );
  if (!inputPick) return undefined;

  const outputPick = await vscode.window.showQuickPick(
    FORMATS.map((label) => ({ label })),
    {
      title: "Fimod: Shape Formats",
      placeHolder: "Output format",
    },
  );
  if (!outputPick) return undefined;

  return { inputFormat: inputPick.label, outputFormat: outputPick.label };
}

export async function pickMoldOrExpressionNew(
  localMolds?: MaybePromise<LocalMoldNode[] | undefined>,
  detectedFormat?: string,
  initialValue?: string,
): Promise<PickResult | undefined> {
  const config = vscode.workspace.getConfiguration("fimod.shape");
  let previewEnabled = config.get<boolean>("preview", true);
  let format: ShapeFormatSelection = {};
  const molds = listMolds();
  let value = initialValue;

  while (true) {
    const outcome = await pickChoiceFromItems({
      title: `Fimod: Shape · Formats ${formatLabel(format, detectedFormat)} · Preview ${previewEnabled ? "on" : "off"}`,
      placeholder: "Select a mold, type a Python expression, or change options below",
      optionItems: optionItems(previewEnabled, format, detectedFormat),
      localMolds,
      molds,
      initialValue: value,
    });
    if (!outcome) return undefined;
    const { item } = outcome;
    // Keep what the user typed when they only changed an option.
    value = outcome.value;

    if (item.action === "preview") {
      previewEnabled = !previewEnabled;
      continue;
    }
    if (item.action === "formats") {
      const next = await pickShapeFormats(detectedFormat, format);
      if (next) {
        format = next;
      }
      continue;
    }
    if (item.choice) {
      rememberChoice(item.choice);
      return {
        choice: item.choice,
        preview: previewEnabled,
        chooseFormats: false,
        inputFormat: format.inputFormat,
        outputFormat: format.outputFormat,
      };
    }
  }
}

export async function pickMoldOrExpressionWizard(
  localMolds?: MaybePromise<LocalMoldNode[] | undefined>,
  detectedFormat?: string,
): Promise<PickResult | undefined> {
  const config = vscode.workspace.getConfiguration("fimod.shape");
  const format = await pickShapeFormats(detectedFormat, {});
  if (!format) return undefined;

  const previewDefault = config.get<boolean>("preview", true);
  const previewPick = await vscode.window.showQuickPick(
    [
      {
        label: "$(eye) Preview: on",
        description: "show diff before applying",
        preview: true,
        picked: previewDefault,
      },
      {
        label: "$(eye-closed) Preview: off",
        description: "apply directly",
        preview: false,
        picked: !previewDefault,
      },
    ],
    {
      title: "Fimod: Shape Wizard",
      placeHolder: "Choose preview behavior",
    },
  );
  if (!previewPick) return undefined;

  const outcome = await pickChoiceFromItems({
    title: `Fimod: Shape Wizard · Formats ${formatLabel(format, detectedFormat)}`,
    placeholder: "Select a mold, or type a Python expression",
    localMolds,
    molds: listMolds(),
  });
  const item = outcome?.item;
  if (!item?.choice) return undefined;

  rememberChoice(item.choice);
  return {
    choice: item.choice,
    preview: previewPick.preview,
    chooseFormats: false,
    inputFormat: format.inputFormat,
    outputFormat: format.outputFormat,
  };
}
