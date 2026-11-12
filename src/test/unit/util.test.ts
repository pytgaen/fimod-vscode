import * as assert from "assert";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import {
  safeJsonParse,
  escapeHtml,
  createTTLCache,
  getBinaryName,
  compareVersions,
  findSha256Checksum,
  isVersionAtLeast,
  parseFimodVersion,
  requireSha256Checksum,
  httpGet,
  expandMoldTestsDirPattern,
  qualifyRegistryMoldRef,
} from "../../util.js";

async function withHttpServer(handler: http.RequestListener, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

suite("safeJsonParse", () => {
  test("parses valid JSON", () => {
    assert.deepStrictEqual(safeJsonParse('{"a":1}', null), { a: 1 });
  });

  test("returns fallback on invalid JSON", () => {
    assert.strictEqual(safeJsonParse("not json", 42), 42);
  });

  test("returns fallback on empty string", () => {
    assert.deepStrictEqual(safeJsonParse("", []), []);
  });
});

suite("command path helpers", () => {
  const workspaceFolder = path.join(path.parse(process.cwd()).root, "workspace");
  const moldPath = path.join(workspaceFolder, "molds", "upper.py");

  test("expands placeholders stored in a tests directory override", () => {
    assert.strictEqual(
      expandMoldTestsDirPattern("${workspaceFolder}/custom/${moldName}", moldPath, workspaceFolder),
      path.join(workspaceFolder, "custom", "upper"),
    );
  });

  test("qualifies a registry mold with its selected source", () => {
    assert.strictEqual(qualifyRegistryMoldRef("shared", "secondary"), "@secondary/shared");
    assert.strictEqual(qualifyRegistryMoldRef("@shared", "@secondary"), "@secondary/shared");
    assert.strictEqual(qualifyRegistryMoldRef("@secondary/shared", "primary"), "@secondary/shared");
  });
});

suite("findSha256Checksum", () => {
  const asset = "fimod-v0.9.0-x86_64-unknown-linux-musl.tar.gz";
  const checksum = "3387365ff16b3b9767190ec67e972011d28bd876a7a039ee9c519febd29ecc60";

  test("finds an exact release asset", () => {
    assert.strictEqual(findSha256Checksum(`${checksum} ${asset}\n`, asset), checksum);
  });

  test("accepts common binary and relative filename markers", () => {
    assert.strictEqual(findSha256Checksum(`${checksum} *./${asset}\n`, asset), checksum);
  });

  test("does not match a filename that only contains the asset name", () => {
    assert.strictEqual(findSha256Checksum(`${checksum} prefix-${asset}\n`, asset), undefined);
  });

  test("rejects conflicting checksums for the same asset", () => {
    const conflicting = "a".repeat(64);
    assert.strictEqual(findSha256Checksum(`${checksum} ${asset}\n${conflicting} ${asset}\n`, asset), undefined);
  });

  test("requires an available checksum file", () => {
    assert.throws(() => requireSha256Checksum(404, "", asset, "checksums.txt"), /unavailable \(HTTP 404\)/);
  });

  test("requires an exact unambiguous asset checksum", () => {
    assert.throws(
      () => requireSha256Checksum(200, `${checksum} another-asset.tar.gz\n`, asset, "checksums.txt"),
      /not found or ambiguous/,
    );
  });
});

suite("escapeHtml", () => {
  test("escapes ampersand", () => {
    assert.strictEqual(escapeHtml("a&b"), "a&amp;b");
  });

  test("escapes angle brackets", () => {
    assert.strictEqual(escapeHtml("<script>"), "&lt;script&gt;");
  });

  test("escapes double quotes", () => {
    assert.strictEqual(escapeHtml('"quoted"'), "&quot;quoted&quot;");
  });

  test("leaves plain text untouched", () => {
    assert.strictEqual(escapeHtml("hello world"), "hello world");
  });
});

suite("createTTLCache", () => {
  test("returns undefined before any set", () => {
    const cache = createTTLCache<string>(1000);
    assert.strictEqual(cache.get(), undefined);
  });

  test("returns value within TTL", () => {
    const cache = createTTLCache<number>(5000);
    cache.set(99);
    assert.strictEqual(cache.get(), 99);
  });

  test("returns undefined after TTL expired", async () => {
    const cache = createTTLCache<number>(10);
    cache.set(7);
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(cache.get(), undefined);
  });

  test("invalidate clears all entries", () => {
    const cache = createTTLCache<string>(5000);
    cache.set("a", "key1");
    cache.set("b", "key2");
    cache.invalidate();
    assert.strictEqual(cache.get("key1"), undefined);
    assert.strictEqual(cache.get("key2"), undefined);
  });
});

suite("getBinaryName", () => {
  test("returns fimod on non-windows", () => {
    if (process.platform !== "win32") {
      assert.strictEqual(getBinaryName(), "fimod");
    }
  });
});

suite("version helpers", () => {
  test("parses fimod version output", () => {
    assert.strictEqual(parseFimodVersion("fimod 0.7.0 standard"), "0.7.0");
  });

  test("compares semantic versions", () => {
    assert.strictEqual(compareVersions("0.7.1", "0.7.0"), 1);
    assert.strictEqual(compareVersions("0.6.9", "0.7.0"), -1);
    assert.strictEqual(compareVersions("v0.7.0", "0.7.0"), 0);
  });

  test("treats prerelease as lower than the stable release", () => {
    assert.strictEqual(isVersionAtLeast("0.7.0-alpha.1", "0.7.0"), false);
    assert.strictEqual(isVersionAtLeast("0.7.0", "0.7.0"), true);
  });
});

suite("httpGet", () => {
  test("follows redirects and returns a bounded response", async () => {
    await withHttpServer(
      (request, response) => {
        if (request.url === "/redirect") {
          response.writeHead(302, { location: "/payload" });
          response.end();
          return;
        }
        response.writeHead(200, { "content-type": "text/plain" });
        response.end("payload");
      },
      async (baseUrl) => {
        const result = await httpGet(`${baseUrl}/redirect`, { timeoutMs: 1_000, maxResponseBytes: 32 });
        assert.strictEqual(result.status, 200);
        assert.strictEqual(result.body.toString("utf8"), "payload");
      },
    );
  });

  test("rejects a chunked response that exceeds the memory limit", async () => {
    await withHttpServer(
      (_request, response) => {
        response.writeHead(200);
        response.write("12345");
        response.end("67890");
      },
      async (baseUrl) => {
        await assert.rejects(
          httpGet(baseUrl, { timeoutMs: 1_000, maxResponseBytes: 8 }),
          /HTTP response exceeded 8 bytes/,
        );
      },
    );
  });

  test("rejects an advertised response larger than the memory limit", async () => {
    await withHttpServer(
      (_request, response) => {
        response.writeHead(200, { "content-length": "100" });
        response.end();
      },
      async (baseUrl) => {
        await assert.rejects(
          httpGet(baseUrl, { timeoutMs: 1_000, maxResponseBytes: 8 }),
          /HTTP response exceeded 8 bytes/,
        );
      },
    );
  });

  test("aborts a request after the configured inactivity timeout", async () => {
    await withHttpServer(
      (_request, _response) => {
        // Keep the connection open without sending headers or body data.
      },
      async (baseUrl) => {
        await assert.rejects(httpGet(baseUrl, { timeoutMs: 30, maxResponseBytes: 32 }), /timed out after 30 ms/);
      },
    );
  });
});
