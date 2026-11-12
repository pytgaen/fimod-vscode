import type { ShapeArgsInput } from "./fimodArgs.js";

type TomlValue = string | number | bigint | boolean | Date | TomlValue[] | TomlTable;
type TomlTable = { [key: string]: TomlValue };

const { parse: parseToml } = require("smol-toml") as {
  parse(text: string, options: { integersAsBigInt: "asNeeded" }): TomlTable;
};

const MIN_TOML_INTEGER = -(1n << 63n);
const MAX_TOML_INTEGER = (1n << 63n) - 1n;
const VARIABLE_NAME_PATTERN = /^[A-Za-z_][\w.-]*$/;
const VARIABLE_PLACEHOLDER_PATTERN = /\{([A-Za-z_][\w.-]*)\}/g;

export type ClayScalar = string | number | boolean;
export type ClayValue = ClayScalar | ClayValue[] | { [key: string]: ClayValue };

export interface ClayVariable {
  type: string;
  label?: string;
  default?: ClayScalar;
  placeholder?: string;
  options?: string[];
  glob?: string;
  dir?: string;
  command?: string;
  input?: string;
  script?: string;
  args?: Record<string, ClayValue>;
  debounce_ms?: number;
}

export interface ClayMoldSpec {
  input?: string;
  script?: string;
  args?: Record<string, ClayValue>;
  inputFormat?: string;
  outputFormat?: string;
  input_format?: string;
  output_format?: string;
  debug?: boolean;
}

export interface ClayCommandSpec {
  template?: string;
  command?: string;
  run?: "reactive" | "debounce" | "manual" | string;
  timeout_ms?: number;
}

export interface ClayPaneSpec {
  source: string;
  title?: string;
  border?: boolean;
  scroll?: boolean;
  height?: number;
}

export interface ClayLayoutSpec {
  grid: string;
  panes: Record<string, ClayPaneSpec>;
}

export interface ClaymationSpec {
  version?: string;
  meta: Record<string, ClayValue>;
  vars: Record<string, ClayVariable>;
  mold?: ClayMoldSpec;
  command?: ClayCommandSpec;
  layout: ClayLayoutSpec;
}

export interface ClayLayoutMatrix {
  rows: string[][];
  columns: number;
}

export interface ClayMoldRunPlan extends ShapeArgsInput {
  inlineScript?: string;
}

export type ClayValueMap = Record<string, string>;

export interface LatestRunGate {
  begin(): number;
  isCurrent(generation: number): boolean;
}

export function createLatestRunGate(): LatestRunGate {
  let currentGeneration = 0;
  return {
    begin: () => ++currentGeneration,
    isCurrent: (generation) => generation === currentGeneration,
  };
}

export class ClaymationParseError extends Error {
  constructor(
    message: string,
    readonly line?: number,
    readonly column?: number,
  ) {
    const location = line === undefined ? "" : `Line ${line}${column === undefined ? "" : `, column ${column}`}: `;
    super(`${location}${message}`);
    this.name = "ClaymationParseError";
  }
}

function isRecord(value: ClayValue | undefined): value is Record<string, ClayValue> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function scalarToString(value: ClayValue | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

function scalarToBoolean(value: ClayValue | undefined): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "string")
    return value.toLowerCase() === "true" ? true : value.toLowerCase() === "false" ? false : undefined;
  return undefined;
}

function stringArray(value: ClayValue | undefined): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((item) => scalarToString(item) ?? "");
}

function normalizeTomlTable(table: TomlTable): Record<string, ClayValue> {
  const normalized = Object.create(null) as Record<string, ClayValue>;
  for (const [key, value] of Object.entries(table)) normalized[key] = normalizeTomlValue(value);
  return normalized;
}

function normalizeTomlValue(value: TomlValue): ClayValue {
  if (typeof value === "bigint") {
    if (value < MIN_TOML_INTEGER || value > MAX_TOML_INTEGER) {
      throw new ClaymationParseError(`TOML integer ${value} is outside the signed 64-bit range`);
    }
    return value.toString();
  }
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(normalizeTomlValue);
  if (value && typeof value === "object") return normalizeTomlTable(value);
  return value;
}

function parseTomlDocument(text: string): Record<string, ClayValue> {
  try {
    return normalizeTomlTable(parseToml(text.replace(/^\uFEFF/, ""), { integersAsBigInt: "asNeeded" }));
  } catch (error) {
    if (isTomlError(error)) {
      const message = error.message.split("\n\n", 1)[0].replace(/^Invalid TOML document:\s*/, "");
      throw new ClaymationParseError(message, error.line, error.column);
    }
    throw new ClaymationParseError(error instanceof Error ? error.message : String(error));
  }
}

function isTomlError(error: unknown): error is Error & { line: number; column: number } {
  if (!(error instanceof Error)) return false;
  const candidate = error as Error & { line?: unknown; column?: unknown };
  return Number.isInteger(candidate.line) && Number.isInteger(candidate.column);
}

function normalizeVariable(raw: ClayValue, name: string): ClayVariable {
  if (!isRecord(raw)) throw new ClaymationParseError(`Variable "${name}" must be a table`);
  const type = scalarToString(raw.type) ?? "text";
  return {
    type,
    label: scalarToString(raw.label),
    default:
      typeof raw.default === "string" || typeof raw.default === "number" || typeof raw.default === "boolean"
        ? raw.default
        : undefined,
    placeholder: scalarToString(raw.placeholder),
    options: stringArray(raw.options),
    glob: scalarToString(raw.glob),
    dir: scalarToString(raw.dir),
    command: scalarToString(raw.command),
    input: scalarToString(raw.input),
    script: scalarToString(raw.script),
    args: isRecord(raw.args) ? raw.args : undefined,
    debounce_ms: typeof raw.debounce_ms === "number" ? raw.debounce_ms : undefined,
  };
}

function normalizeMold(raw: unknown): ClayMoldSpec | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const table = raw as Record<string, ClayValue>;
  return {
    input: scalarToString(table.input),
    script: scalarToString(table.script),
    args: isRecord(table.args) ? table.args : undefined,
    inputFormat: scalarToString(table.inputFormat),
    outputFormat: scalarToString(table.outputFormat),
    input_format: scalarToString(table.input_format),
    output_format: scalarToString(table.output_format),
    debug: scalarToBoolean(table.debug),
  };
}

function normalizeCommand(raw: unknown): ClayCommandSpec | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const table = raw as Record<string, ClayValue>;
  return {
    template: scalarToString(table.template),
    command: scalarToString(table.command),
    run: scalarToString(table.run),
    timeout_ms: typeof table.timeout_ms === "number" ? table.timeout_ms : undefined,
  };
}

function normalizePane(value: ClayValue, id: string): ClayPaneSpec {
  if (typeof value === "string") return { source: value };
  if (isRecord(value)) {
    const source = scalarToString(value.source) ?? id;
    return {
      source,
      title: scalarToString(value.title),
      border: scalarToBoolean(value.border),
      scroll: scalarToBoolean(value.scroll),
      height: typeof value.height === "number" ? value.height : undefined,
    };
  }
  return { source: id };
}

function defaultLayout(root: Record<string, unknown>): ClayLayoutSpec {
  if (root.mold && root.command) {
    return { grid: "vv|oo\nvv|cc", panes: { v: { source: "vars" }, o: { source: "mold" }, c: { source: "command" } } };
  }
  if (root.command) {
    return { grid: "vv|cc\nvv|cc", panes: { v: { source: "vars" }, c: { source: "command" } } };
  }
  return { grid: "vv|oo\nvv|oo", panes: { v: { source: "vars" }, o: { source: "mold" } } };
}

function normalizeLayout(root: Record<string, unknown>): ClayLayoutSpec {
  const fallback = defaultLayout(root);
  const rawLayout =
    root.layout && typeof root.layout === "object" && !Array.isArray(root.layout)
      ? (root.layout as Record<string, ClayValue>)
      : undefined;
  if (!rawLayout) return fallback;
  const panesRaw = isRecord(rawLayout.panes) ? rawLayout.panes : (Object.create(null) as Record<string, ClayValue>);
  const panes = Object.create(null) as Record<string, ClayPaneSpec>;
  for (const [id, value] of Object.entries(panesRaw)) {
    panes[id] = normalizePane(value, id);
  }
  const grid = scalarToString(rawLayout.grid) ?? fallback.grid;
  const matrix = parseLayoutMatrix(grid);
  for (const row of matrix.rows) {
    for (const id of row) {
      if (id !== "." && !panes[id]) panes[id] = fallback.panes[id] ?? { source: id };
    }
  }
  return { grid, panes: Object.keys(panes).length > 0 ? panes : fallback.panes };
}

export function parseClaymation(text: string): ClaymationSpec {
  const root = parseTomlDocument(text);

  const rawVars =
    root.vars && typeof root.vars === "object" && !Array.isArray(root.vars)
      ? (root.vars as Record<string, ClayValue>)
      : (Object.create(null) as Record<string, ClayValue>);
  const vars = Object.create(null) as Record<string, ClayVariable>;
  for (const [name, value] of Object.entries(rawVars)) {
    if (!VARIABLE_NAME_PATTERN.test(name)) {
      throw new ClaymationParseError(
        `Variable name "${name}" must start with a letter or underscore and contain only letters, digits, underscores, dots, or hyphens`,
      );
    }
    vars[name] = normalizeVariable(value, name);
  }

  const meta =
    root.meta && typeof root.meta === "object" && !Array.isArray(root.meta)
      ? (root.meta as Record<string, ClayValue>)
      : (Object.create(null) as Record<string, ClayValue>);
  return {
    version: typeof root.version === "string" ? root.version : undefined,
    meta,
    vars,
    mold: normalizeMold(root.mold),
    command: normalizeCommand(root.command),
    layout: normalizeLayout(root),
  };
}

export function parseLayoutMatrix(grid: string): ClayLayoutMatrix {
  const rawRows = grid
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !/^[\-=|\s]+$/.test(line));
  const rows = rawRows.map((line) => Array.from(line).filter((ch) => ch !== "|" && !/\s/.test(ch)));
  const columns = rows.reduce((max, row) => Math.max(max, row.length), 0);
  for (const row of rows) {
    while (row.length < columns) row.push(".");
  }
  return { rows, columns };
}

export function cssGridTemplateAreas(matrix: ClayLayoutMatrix): string {
  return matrix.rows.map((row) => `"${row.join(" ")}"`).join("\n");
}

export function initialClayValues(spec: ClaymationSpec): ClayValueMap {
  const values = Object.create(null) as ClayValueMap;
  for (const [name, variable] of Object.entries(spec.vars)) {
    if (variable.type === "toggle") {
      values[name] = String(variable.default === true || variable.default === "true");
    } else if (variable.default !== undefined) {
      values[name] = String(variable.default);
    } else if (variable.type === "select" && variable.options && variable.options.length > 0) {
      values[name] = variable.options[0];
    } else {
      values[name] = "";
    }
  }
  return values;
}

export function interpolate(template: string, values: ClayValueMap): string {
  return template.replace(VARIABLE_PLACEHOLDER_PATTERN, (_match, name: string) =>
    Object.prototype.hasOwnProperty.call(values, name) ? values[name] : "",
  );
}

function isPathLike(script: string): boolean {
  return /^(\.{1,2}[\\/]|[\\/]|~[\\/])/.test(script) || /\.py$/i.test(script);
}

export function buildMoldRunPlan(spec: ClaymationSpec, values: ClayValueMap): ClayMoldRunPlan | undefined {
  if (!spec.mold) return undefined;
  const mold = spec.mold;
  const plan: ClayMoldRunPlan = {
    debug: mold.debug,
    inputPath: mold.input ? interpolate(mold.input, values) : undefined,
    inputFormat: mold.inputFormat ?? mold.input_format,
    outputFormat: mold.outputFormat ?? mold.output_format,
  };
  if (mold.args) {
    plan.moldArgs = Object.entries(mold.args).map(
      ([key, value]) => `${key}=${interpolate(scalarToString(value) ?? String(value), values)}`,
    );
  }
  const script = mold.script ? interpolate(mold.script, values).trim() : "";
  if (script) {
    if (script.startsWith("@") || isPathLike(script)) {
      plan.mold = script;
    } else if (script.includes("\n") || script.includes("def transform")) {
      plan.inlineScript = script;
    } else {
      plan.expression = script;
    }
  }
  return plan;
}

export function commandTemplate(spec: ClayCommandSpec | undefined): string | undefined {
  return spec?.template ?? spec?.command;
}

export function buildCommandText(command: ClayCommandSpec | undefined, values: ClayValueMap): string | undefined {
  const template = commandTemplate(command);
  return template ? interpolate(template, values) : undefined;
}
