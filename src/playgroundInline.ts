export function materializeInlineScript(script: string): string {
  if (script.includes("def transform")) {
    return script;
  }
  return `def transform(data, args, env, headers, pipeline, **_):\n    return ${script}`;
}
