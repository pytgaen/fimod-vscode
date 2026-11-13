import * as assert from "assert";
import { detectFormat, fileExtensionForFormat, formatFromPath, languageForFormat } from "../../formatDetect.js";

suite("formatFromPath", () => {
  test("maps known extensions case-insensitively", () => {
    assert.strictEqual(formatFromPath("/data/people.csv"), "csv");
    assert.strictEqual(formatFromPath("/data/config.YML"), "yaml");
    assert.strictEqual(formatFromPath("/data/events.jsonl"), "ndjson");
    assert.strictEqual(formatFromPath("/data/pyproject.toml"), "toml");
  });

  test("returns undefined for unknown or missing paths", () => {
    assert.strictEqual(formatFromPath("/data/input"), undefined);
    assert.strictEqual(formatFromPath("/data/app.log"), undefined);
    assert.strictEqual(formatFromPath(undefined), undefined);
  });
});

suite("detectFormat", () => {
  test("a dedicated editor language wins over the path", () => {
    assert.strictEqual(detectFormat("a: 1", "json", "/data/file.yaml"), "json");
  });

  test("a plain-text editor uses the file extension (CSV without a CSV extension installed)", () => {
    assert.strictEqual(detectFormat("name,age\nana,42\n", "plaintext", "/data/people.csv"), "csv");
  });

  test("a plain-text editor without a known extension stays txt", () => {
    assert.strictEqual(detectFormat("Note: hello", "plaintext", "/data/notes.log"), "txt");
    assert.strictEqual(detectFormat("Note: hello", "plaintext"), "txt");
  });

  test("Playground input uses the loaded file extension", () => {
    assert.strictEqual(detectFormat("name: api\nreplicas: 2\n", "", "/data/deploy.yaml"), "yaml");
    assert.strictEqual(detectFormat("name,age\nana,42\n", "", "/data/people.csv"), "csv");
  });

  test("content without a language or path is sniffed conservatively", () => {
    assert.strictEqual(detectFormat('{"a": 1}', ""), "json");
    assert.strictEqual(detectFormat("[1, 2]", ""), "json");
    assert.strictEqual(detectFormat("[1]", ""), "json");
    assert.strictEqual(detectFormat("---\na: 1\n", ""), "yaml");
    assert.strictEqual(detectFormat("name: api\nreplicas: 2\n", ""), "yaml");
    assert.strictEqual(detectFormat("- a\n- b\n", ""), "yaml");
    assert.strictEqual(detectFormat("# comment\n[server]\nport = 8080\n", ""), "toml");
    assert.strictEqual(detectFormat('title = "a: b"\n', ""), "toml");
    assert.strictEqual(detectFormat("name,age\nana,42\n", ""), undefined);
    assert.strictEqual(detectFormat("", ""), undefined);
  });
});

suite("fileExtensionForFormat", () => {
  test("maps output formats to file extensions", () => {
    assert.strictEqual(fileExtensionForFormat("json-compact"), "json");
    assert.strictEqual(fileExtensionForFormat("yaml"), "yaml");
    assert.strictEqual(fileExtensionForFormat("lines"), "txt");
    assert.strictEqual(fileExtensionForFormat("raw"), "txt");
    assert.strictEqual(fileExtensionForFormat(undefined), "txt");
    assert.strictEqual(fileExtensionForFormat("unknown"), "txt");
  });
});

suite("languageForFormat", () => {
  const installed = ["json", "jsonl", "yaml", "plaintext"];

  test("picks the installed language for each output format", () => {
    assert.strictEqual(languageForFormat("json-compact", installed), "json");
    assert.strictEqual(languageForFormat("ndjson", installed), "jsonl");
    assert.strictEqual(languageForFormat("yaml", installed), "yaml");
  });

  test("falls back when a language is not installed", () => {
    assert.strictEqual(languageForFormat("ndjson", ["json"]), "json");
    assert.strictEqual(languageForFormat("toml", installed), "plaintext");
    assert.strictEqual(languageForFormat("lines", installed), "plaintext");
    assert.strictEqual(languageForFormat(undefined, installed), "plaintext");
  });
});
