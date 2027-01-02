import assert from "node:assert/strict";
import test from "node:test";
import {
  __TEST_ONLY__ as WEB_API_TEST_ONLY,
  getCodexThreadState,
  listCodexCollaborationModes,
  listCodexModels,
} from "../../web/api";
import {
  getCodexProjects,
  getThreadReadStates,
} from "../../web/codex-organization-api";
import { requestJson } from "../../web/transport";
import {
  addCodexHomeToApiUrl,
  codexHomeIdFromHash,
  hrefWithCodexHome,
  pinCodexHomeToApiUrl,
  setActiveCodexHomeId,
} from "../../web/codex-home-scope";
import { RemoteClient } from "../../web/remote-client";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
  });
}

test.afterEach(() => {
  setActiveCodexHomeId("main");
  WEB_API_TEST_ONLY.resetApiRequestCaches();
});

test("API URL scoping preserves main URLs and existing query parameters", () => {
  assert.equal(addCodexHomeToApiUrl("/api/sessions", "main"), "/api/sessions");
  assert.equal(
    addCodexHomeToApiUrl("/api/sessions?limit=10", "work"),
    "/api/sessions?limit=10&codexHome=work",
  );
  assert.equal(
    addCodexHomeToApiUrl("/api/codex-homes", "work"),
    "/api/codex-homes",
  );
  assert.equal(
    addCodexHomeToApiUrl("/api/codex-deck/config", "work"),
    "/api/codex-deck/config",
  );
  assert.equal(
    addCodexHomeToApiUrl("/api/system/context", "work"),
    "/api/system/context",
  );
  assert.equal(
    addCodexHomeToApiUrl("/assets/app.js", "work"),
    "/assets/app.js",
  );
});

test("embedded media retains its sequence and home when the transport scopes a request", () => {
  const ref =
    "/api/conversation/s1/media/0123456789abcdef0123456789abcdef?sequence=3";
  for (const home of ["main", "agent:a", "llm:b", "work"]) {
    const scoped = pinCodexHomeToApiUrl(ref, home);
    assert.equal(
      addCodexHomeToApiUrl(scoped, "other"),
      ref + "&codexHome=" + (home === "work" ? "work" : "main"),
    );
  }
  assert.equal(pinCodexHomeToApiUrl(ref), ref);
});

test("a chat provider or an agent uses the main home's services", () => {
  for (const origin of ["agent:kimi", "llm:openai"]) {
    assert.equal(
      addCodexHomeToApiUrl(
        "/api/plugins/codex-deck.translation/routes/translate",
        origin,
      ),
      "/api/plugins/codex-deck.translation/routes/translate",
    );
    assert.equal(
      addCodexHomeToApiUrl("/api/sessions/kimi%2Fabc/diff", origin),
      "/api/sessions/kimi%2Fabc/diff",
    );
  }
});

test("Codex model caches are isolated by active home", async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    return jsonResponse({
      models: [
        { id: url.includes("codexHome=work") ? "work-model" : "main-model" },
      ],
    });
  };

  try {
    setActiveCodexHomeId("main");
    assert.equal((await listCodexModels())[0]?.id, "main-model");
    assert.equal((await listCodexModels())[0]?.id, "main-model");

    setActiveCodexHomeId("work");
    assert.equal((await listCodexModels())[0]?.id, "work-model");
    assert.equal((await listCodexModels())[0]?.id, "work-model");

    setActiveCodexHomeId("main");
    assert.equal((await listCodexModels())[0]?.id, "main-model");

    assert.deepEqual(calls, [
      "/api/codex/models",
      "/api/codex/models?codexHome=work",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a busy home's background RPCs leave connections for session history", async (t) => {
  let release!: () => void;
  const busy = new Promise<void>((resolve) => {
    release = resolve;
  });
  const urls: URL[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input, "http://codex-deck.local");
    urls.push(url);
    if (url.pathname.startsWith("/api/codex/")) await busy;
    return jsonResponse({});
  });

  setActiveCodexHomeId("work");
  const snapshots = Promise.all([
    getThreadReadStates(),
    getCodexProjects(["running"]),
    listCodexModels(),
    listCodexCollaborationModes(),
    getCodexThreadState("running", "turn-1"),
  ]);
  try {
    await requestJson("/api/conversation/running/messages");
    assert.deepEqual(
      urls.map((url) => url.pathname),
      [
        "/api/codex/read-states",
        "/api/codex/projects",
        "/api/conversation/running/messages",
      ],
    );
    setActiveCodexHomeId("other");
  } finally {
    release();
    await snapshots;
  }
  assert.equal(urls.length, 6);
  assert.ok(urls.every((url) => url.searchParams.get("codexHome") === "work"));
});

test("remote requests preserve the selected Codex home in the relay path", async () => {
  class CapturingRemoteClient extends RemoteClient {
    public capturedBody: unknown = null;

    public override async callRemote<T>(
      _method: string,
      body: unknown,
    ): Promise<T> {
      this.capturedBody = body;
      return { status: 200, body: { projects: [] } } as T;
    }
  }

  const client = new CapturingRemoteClient();
  setActiveCodexHomeId("work");
  await client.requestJson("/api/projects?archived=false");

  assert.deepEqual(client.capturedBody, {
    method: "GET",
    path: "/api/projects?archived=false&codexHome=work",
    body: undefined,
  });
});

test("codexHomeIdFromHash reads the home a page address names", () => {
  assert.equal(codexHomeIdFromHash(""), "main");
  assert.equal(codexHomeIdFromHash("#"), "main");
  assert.equal(codexHomeIdFromHash("#work"), "work");
  assert.equal(codexHomeIdFromHash("#llm:openai"), "llm:openai");
  assert.equal(codexHomeIdFromHash("#llm%3Aopen%20ai"), "llm:open ai");
  assert.equal(codexHomeIdFromHash("#50%"), "50%");
});

test("hrefWithCodexHome names the home in the fragment and keeps the rest", () => {
  const base = "http://localhost:12001/?embed=1";
  assert.equal(hrefWithCodexHome(base, "work"), `${base}#work`);
  assert.equal(hrefWithCodexHome(`${base}#work`, "main"), base);
  assert.equal(hrefWithCodexHome(`${base}#work`, ""), base);
  assert.equal(
    hrefWithCodexHome(`${base}#work`, "llm:open ai"),
    `${base}#llm:open%20ai`,
  );
  assert.equal(
    codexHomeIdFromHash(new URL(hrefWithCodexHome(base, "a#b/c?d")).hash),
    "a#b/c?d",
  );
});
