import assert from "node:assert/strict";
import test from "node:test";
import { requestLocalJson } from "../../web/transport/shared";
import { createPluginApi } from "../../web/deck-plugins-api";

function mockFetch(
  t: test.TestContext,
  body: string,
  init: { status?: number; contentType?: string } = {},
) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(body, {
      status: init.status ?? 200,
      headers: { "content-type": init.contentType ?? "application/json" },
    });
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
}

test("valid JSON objects with a text field are returned, not treated as non-JSON", async (t) => {
  const job = {
    state: "done",
    step: null,
    progress: null,
    result: {
      text: "Write a new plugin: migrate dsh-context.",
      context: [],
      baseInstructions: null,
      applied: [],
    },
    error: null,
  };
  mockFetch(t, JSON.stringify(job));
  assert.deepEqual(
    await requestLocalJson("/api/plugins/first-message/job-1"),
    job,
  );
});

test("finished first-message jobs are readable through the plugin API", async (t) => {
  mockFetch(
    t,
    JSON.stringify({
      state: "done",
      step: null,
      progress: null,
      result: {
        text: "Prepended rules\n\nOriginal message",
        context: ["Project rules"],
        baseInstructions: null,
        applied: ["prompt-allocator"],
      },
      error: null,
    }),
  );
  const job = await createPluginApi("main").readFirstMessage("job-2");
  assert.equal(job.state, "done");
  assert.equal(job.result?.text, "Prepended rules\n\nOriginal message");
  assert.deepEqual(job.result?.applied, ["prompt-allocator"]);
});

test("successful non-JSON bodies still raise a non-JSON error", async (t) => {
  mockFetch(t, "<html>proxy page</html>", { contentType: "text/html" });
  await assert.rejects(
    requestLocalJson("/api/sessions"),
    /Endpoint returned a non-JSON response \(text\/html\): <html>proxy page<\/html>/,
  );
});

test("failed responses prefer the JSON error and fall back to a non-JSON preview", async (t) => {
  mockFetch(
    t,
    JSON.stringify({ error: "Plugin hook job expired or was not found." }),
    { status: 404 },
  );
  await assert.rejects(
    requestLocalJson("/api/x"),
    /^Error: Plugin hook job expired or was not found\.$/,
  );
  mockFetch(t, "Bad gateway", { status: 502, contentType: "text/plain" });
  await assert.rejects(
    requestLocalJson("/api/x"),
    /Request failed with status 502 \(text\/plain\): Bad gateway/,
  );
  mockFetch(t, JSON.stringify({ text: "not an error field" }), { status: 500 });
  await assert.rejects(
    requestLocalJson("/api/x"),
    /^Error: Request failed with status 500$/,
  );
});

test("empty and null bodies resolve to an empty object", async (t) => {
  mockFetch(t, "");
  assert.deepEqual(await requestLocalJson("/api/x"), {});
  mockFetch(t, "null");
  assert.deepEqual(await requestLocalJson("/api/x"), {});
});
