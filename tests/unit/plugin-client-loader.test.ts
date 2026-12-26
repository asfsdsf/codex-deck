import assert from "node:assert/strict";
import test from "node:test";
import type { ClientModule, PluginSnapshot } from "../../plugin-sdk";
import {
  createPluginModuleCache,
  pluginClientRevision,
  pluginSourceUrl,
  PluginModuleLoader,
  type PluginModuleCache,
  type PluginModuleSource,
} from "../../web/plugin-host/loader";
import { testPluginUuid } from "./test-utils";

function snapshot(
  id: string,
  options: {
    source?: "builtin" | "package";
    clientRev?: string | null;
    hasClient?: boolean;
  } = {},
): PluginSnapshot {
  const source = options.source ?? "package";
  return {
    info: {
      id,
      uuid: testPluginUuid(id),
      name: id,
      version: "1.0.0",
      description: "",
      source,
      scope: "home",
      hash: "h1",
    },
    enabled: true,
    canDisable: true,
    state: { kind: "active", since: 1 },
    provides: [],
    inject: { required: [], optional: [] },
    hasClient: options.hasClient ?? true,
    clientRev: options.clientRev === undefined ? "r1" : options.clientRev,
    lastError: null,
    dependencies: [],
    origin: null,
    homes: ["codex", "agent", "chat"],
    disabledHomes: [],
  };
}

const module: ClientModule = { apply() {} };

/** A loader whose blob URLs and imports are recorded instead of evaluated. */
function harness(
  source: Partial<PluginModuleSource> = {},
  options: { homeId?: string; cache?: PluginModuleCache } = {},
) {
  const blobs = new Map<string, Blob>();
  const imported: string[] = [];
  const revoked: string[] = [];
  const calls = { client: 0, asset: 0 };
  const loader = new PluginModuleLoader({
    homeId: options.homeId ?? "main",
    cache: options.cache ?? createPluginModuleCache(),
    source: {
      client: async (id) => {
        calls.client++;
        return { rev: "r1", code: `export default "${id}";` };
      },
      asset: async () => {
        calls.asset++;
        return { mime: "text/plain", base64: "" };
      },
      ...source,
    },
    createObjectUrl: (blob) => {
      const url = `blob:test/${blobs.size + 1}`;
      blobs.set(url, blob);
      return url;
    },
    revokeObjectUrl: (url) => void revoked.push(url),
    importModule: async (url) => {
      imported.push(url);
      return { default: module };
    },
  });
  return { loader, blobs, imported, revoked, calls };
}

test("package client modules are imported from a text/javascript blob with a deck-plugin sourceURL", async () => {
  const { loader, blobs, imported, revoked } = harness();
  const loaded = await loader.loadClient(snapshot("acme.demo"), {});
  assert.equal(loaded, module);
  assert.deepEqual(imported, ["blob:test/1"]);
  const blob = blobs.get("blob:test/1")!;
  assert.equal(blob.type, "text/javascript");
  assert.equal(
    await blob.text(),
    'export default "acme.demo";\n//# sourceURL=deck-plugin://main/acme.demo/client.mjs\n',
  );
  // The URL is released once the module has been evaluated.
  assert.deepEqual(revoked, ["blob:test/1"]);
});

test("client modules are cached by home, plugin and revision", async () => {
  const cache = createPluginModuleCache();
  const main = harness({}, { cache });
  await main.loader.loadClient(snapshot("acme.demo"), {});
  await main.loader.loadClient(snapshot("acme.demo"), {});
  assert.equal(main.calls.client, 1);
  assert.equal(main.imported.length, 1);

  await main.loader.loadClient(snapshot("acme.demo", { clientRev: "r2" }), {});
  assert.equal(main.calls.client, 2);

  // Another loader for the same home shares the cache; another home does not.
  const again = harness({}, { cache });
  await again.loader.loadClient(snapshot("acme.demo", { clientRev: "r2" }), {});
  assert.equal(again.calls.client, 0);
  const work = harness({}, { cache, homeId: "work" });
  await work.loader.loadClient(snapshot("acme.demo", { clientRev: "r2" }), {});
  assert.equal(work.calls.client, 1);
  assert.match(
    await work.blobs.get("blob:test/1")!.text(),
    /sourceURL=deck-plugin:\/\/work\/acme\.demo\/client\.mjs/,
  );
});

test("failed loads are not cached and invalid modules are rejected", async () => {
  let attempts = 0;
  const { loader } = harness({
    client: async () => {
      attempts++;
      if (attempts === 1) throw new Error("offline");
      return { rev: "r1", code: "" };
    },
  });
  await assert.rejects(loader.loadClient(snapshot("acme.demo"), {}), /offline/);
  assert.equal(await loader.loadClient(snapshot("acme.demo"), {}), module);
  assert.equal(attempts, 2);

  const invalid = new PluginModuleLoader({
    homeId: "main",
    cache: createPluginModuleCache(),
    source: {
      client: async () => ({ rev: "r1", code: "" }),
      asset: async () => ({ mime: "", base64: "" }),
    },
    createObjectUrl: () => "blob:x",
    revokeObjectUrl: () => {},
    importModule: async () => ({ default: { notApply: true } }),
  });
  await assert.rejects(
    invalid.loadClient(snapshot("acme.bad"), {}),
    /must export default \{ apply\(ctx\) \}/,
  );
});

test("built-ins load through the provided import map and packages without a client load nothing", async () => {
  const { loader, calls } = harness();
  let builtinLoads = 0;
  const builtins = {
    "codex-deck.files": async () => {
      builtinLoads++;
      return { default: module };
    },
  };
  assert.equal(
    await loader.loadClient(
      snapshot("codex-deck.files", { source: "builtin" }),
      builtins,
    ),
    module,
  );
  assert.equal(builtinLoads, 1);
  assert.equal(
    await loader.loadClient(
      snapshot("codex-deck.unknown", { source: "builtin" }),
      builtins,
    ),
    null,
  );
  assert.equal(
    await loader.loadClient(
      snapshot("acme.server-only", { hasClient: false }),
      {},
    ),
    null,
  );
  assert.equal(calls.client, 0);
});

test("asset modules, text and URLs come from base64 JSON assets", async () => {
  const text = "body { color: red } /* café */";
  const base64 = Buffer.from(text, "utf8").toString("base64");
  const requested: string[] = [];
  const { loader, blobs, imported } = harness({
    asset: async (_id, path) => {
      requested.push(path);
      return path.endsWith(".mjs")
        ? {
            mime: "text/javascript",
            base64: Buffer.from("export const ui = 1;").toString("base64"),
          }
        : { mime: "text/css", base64 };
    },
  });

  assert.equal(await loader.assetText("acme.demo", "r1", "ui/app.css"), text);
  const url = await loader.assetUrl("acme.demo", "r1", "ui/app.css");
  assert.equal(blobs.get(url)!.type, "text/css");
  assert.equal(await blobs.get(url)!.text(), text);

  await loader.importAsset("acme.demo", "r1", "ui/app.mjs");
  await loader.importAsset("acme.demo", "r1", "ui/app.mjs");
  assert.equal(imported.length, 1);
  assert.equal(
    await blobs.get(imported[0])!.text(),
    "export const ui = 1;\n//# sourceURL=deck-plugin://main/acme.demo/ui/app.mjs\n",
  );
  // Each file is fetched once per revision.
  assert.deepEqual(requested, ["ui/app.css", "ui/app.mjs"]);
});

test("the shared module cache evicts least recently used entries", async () => {
  const cache = createPluginModuleCache();
  const { loader, calls } = harness({}, { cache });
  for (let index = 0; index < 300; index += 1) {
    await loader.fetchAsset("acme.demo", "r1", `asset-${index}.txt`);
  }

  assert.equal(cache.size, 256);
  await loader.fetchAsset("acme.demo", "r1", "asset-299.txt");
  assert.equal(calls.asset, 300);
  await loader.fetchAsset("acme.demo", "r1", "asset-0.txt");
  assert.equal(calls.asset, 301);
});

test("large cached assets are evicted by their byte weight", async () => {
  const cache = createPluginModuleCache();
  let calls = 0;
  const { loader } = harness(
    {
      asset: async () => {
        calls += 1;
        return {
          mime: "application/octet-stream",
          base64: "x".repeat(17 * 1024 * 1024),
        };
      },
    },
    { cache },
  );

  await loader.fetchAsset("acme.demo", "r1", "large-a.bin");
  await loader.fetchAsset("acme.demo", "r1", "large-b.bin");
  assert.equal(cache.size, 1);
  await loader.fetchAsset("acme.demo", "r1", "large-a.bin");
  assert.equal(calls, 3);
});

test("source URLs encode their segments and revisions cover the package hash", () => {
  assert.equal(
    pluginSourceUrl("llm:a b", "acme.demo", "ui/my file.mjs"),
    "deck-plugin://llm%3Aa%20b/acme.demo/ui/my%20file.mjs",
  );
  assert.equal(pluginClientRevision(snapshot("acme.demo")), "r1@h1");
  assert.equal(
    pluginClientRevision(snapshot("codex-deck.files", { source: "builtin" })),
    "builtin@h1",
  );
});
