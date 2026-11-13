import * as assert from "assert";
import type * as vscode from "vscode";

// The view imports highlight.js CSS as text through esbuild; give plain Node a stub.
const nodeRequire = require as NodeJS.Require;
nodeRequire.extensions[".css"] = (module: NodeJS.Module) => {
  module.exports = { default: "" };
};
const { buildPlaygroundHtml } = nodeRequire("../../playgroundView.js") as typeof import("../../playgroundView.js");

function inlineScripts(html: string): string[] {
  return [...html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)].map((match) => match[1]);
}

suite("Playground webview script", () => {
  // The script is a template literal inside TypeScript: a stray "\n" or backtick
  // breaks it silently and leaves the panel inert.
  for (const testing of [false, true]) {
    test(`parses as JavaScript (testing: ${testing})`, () => {
      const uri = { toString: () => "vscode-resource:/x" } as unknown as vscode.Uri;
      const webview = { cspSource: "vscode-resource:" } as unknown as vscode.Webview;
      const scripts = inlineScripts(buildPlaygroundHtml(webview, uri, uri, testing));
      assert.strictEqual(scripts.length, 1);
      assert.doesNotThrow(() => new Function(scripts[0]));
    });
  }
});
