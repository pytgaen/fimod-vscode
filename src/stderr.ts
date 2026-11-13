export interface FimodMessage {
  level: "info" | "warn" | "error" | "fail" | "verbose" | "trace" | "print";
  text: string;
}

// fimod writes `[INFO]`, `[WARN]`, `[ERROR]`, `[VERBOSE]` and `[TRACE]`. Lower case and
// `[FAIL]` are accepted for compatibility with older outputs.
const MSG_RE = /^\[(info|warn|error|fail|verbose|trace)]\s?(.*)$/i;
const DIAGNOSTIC_PREFIX_RE = /^\[(info|warn|error|fail|verbose|trace)]\s*/i;
const ERROR_PREFIX_RE = /^Error:\s*/;

export function parseStderr(stderr: string): FimodMessage[] {
  if (!stderr.trim()) {
    return [];
  }
  return stderr
    .trim()
    .split(/\r?\n/)
    .map((line) => {
      const m = line.match(MSG_RE);
      if (m) {
        return { level: m[1].toLowerCase() as FimodMessage["level"], text: m[2] };
      }
      return { level: "print" as const, text: line };
    });
}

export function stripDiagnosticPrefix(line: string): string {
  return line.replace(DIAGNOSTIC_PREFIX_RE, "").trim();
}

/**
 * The most specific cause in fimod's stderr.
 *
 * fimod reports errors as `Error: <context>` followed by a `Caused by:` chain, and
 * Python tracebacks end with the exception line, so the cause is the last line.
 */
export function stderrCause(stderr: string): string | undefined {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const last = lines[lines.length - 1];
  if (!last) return undefined;
  return stripDiagnosticPrefix(last).replace(ERROR_PREFIX_RE, "").trim() || undefined;
}
