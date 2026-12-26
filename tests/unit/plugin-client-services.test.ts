import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type {
  PluginJobResponse,
  PluginServiceCallRequest,
  PluginServiceCallResponse,
} from "../../api/plugins/http-types";
import {
  callPluginService,
  PLUGIN_JOB_WAIT_MS,
  PluginServiceError,
  type PluginServiceTransport,
} from "../../web/plugin-host/services";
import { createPluginApi } from "../../web/deck-plugins-api";

function fakeTransport(
  start: () => Promise<PluginServiceCallResponse>,
  jobs: Array<PluginJobResponse | Error | "hang"> = [],
) {
  const log: string[] = [];
  const starts: PluginServiceCallRequest[] = [];
  const transport: PluginServiceTransport = {
    startServiceCall: async (service, method, request) => {
      log.push(`start ${service}.${method}`);
      starts.push(request);
      return start();
    },
    readJob: async (jobId, waitMs) => {
      log.push(`read ${jobId} ${waitMs}`);
      const next = jobs.shift() ?? "hang";
      if (next === "hang") return new Promise<PluginJobResponse>(() => {});
      if (next instanceof Error) throw next;
      return next;
    },
    cancelJob: async (jobId) => {
      log.push(`cancel ${jobId}`);
      return { ok: true };
    },
  };
  return { transport, log, starts };
}

test("a call answered within the server wait returns its result", async () => {
  const { transport, log, starts } = fakeTransport(async () => ({
    done: true,
    result: { value: 42 },
  }));
  assert.deepEqual(
    await callPluginService(transport, {
      service: "acme.demo",
      method: "status",
      params: { threadId: "t1" },
      pluginId: "acme.demo",
    }),
    { value: 42 },
  );
  assert.deepEqual(log, ["start acme.demo.status"]);
  assert.deepEqual(starts, [
    { params: { threadId: "t1" }, pluginId: "acme.demo" },
  ]);
});

test("a long call long-polls its job until it is done", async () => {
  const { transport, log } = fakeTransport(
    async () => ({ done: false, jobId: "j1" }),
    [{ done: false }, { done: false }, { done: true, result: "finished" }],
  );
  assert.equal(
    await callPluginService(transport, { service: "chat", method: "complete" }),
    "finished",
  );
  assert.deepEqual(log, [
    "start chat.complete",
    `read j1 ${PLUGIN_JOB_WAIT_MS}`,
    `read j1 ${PLUGIN_JOB_WAIT_MS}`,
    `read j1 ${PLUGIN_JOB_WAIT_MS}`,
  ]);
  assert.equal(PLUGIN_JOB_WAIT_MS, 20_000);
});

test("a failed job rejects with its plugin error code", async () => {
  const { transport } = fakeTransport(
    async () => ({ done: false, jobId: "j1" }),
    [{ done: true, error: "No lease.", code: "not-runner" }],
  );
  await assert.rejects(
    callPluginService(transport, { service: "sessions", method: "submit" }),
    (error: unknown) =>
      error instanceof PluginServiceError &&
      error.code === "not-runner" &&
      error.message === "No lease.",
  );
});

test("transient poll failures are retried, persistent ones reject", async () => {
  const { signal } = new AbortController();
  const flaky = fakeTransport(
    async () => ({ done: false, jobId: "j1" }),
    [new Error("network"), new Error("network"), { done: true, result: 1 }],
  );
  assert.equal(
    await callPluginService(flaky.transport, {
      service: "s",
      method: "m",
      retryMs: 1,
      signal,
    }),
    1,
  );
  assert.equal(getEventListeners(signal, "abort").length, 0);
  const broken = fakeTransport(
    async () => ({ done: false, jobId: "j2" }),
    [new Error("gone"), new Error("gone"), new Error("gone")],
  );
  await assert.rejects(
    callPluginService(broken.transport, {
      service: "s",
      method: "m",
      retryMs: 1,
      signal,
    }),
    /gone/,
  );
  assert.equal(getEventListeners(signal, "abort").length, 0);
});

test("aborting a call cancels its job, also when the job id arrives late", async () => {
  const polling = fakeTransport(
    async () => ({ done: false, jobId: "j1" }),
    [{ done: false }],
  );
  const controller = new AbortController();
  const call = callPluginService(polling.transport, {
    service: "chat",
    method: "complete",
    signal: controller.signal,
  });
  await setImmediate();
  controller.abort();
  await assert.rejects(call, { name: "AbortError" });
  await setImmediate();
  assert.deepEqual(polling.log.slice(-1), ["cancel j1"]);

  let respond!: (value: PluginServiceCallResponse) => void;
  const late = fakeTransport(
    () =>
      new Promise((resolve) => {
        respond = resolve;
      }),
  );
  const early = new AbortController();
  const pending = callPluginService(late.transport, {
    service: "chat",
    method: "complete",
    signal: early.signal,
  });
  await setImmediate();
  early.abort();
  await assert.rejects(pending, { name: "AbortError" });
  respond({ done: false, jobId: "j9" });
  await setImmediate();
  await setImmediate();
  assert.deepEqual(late.log, ["start chat.complete", "cancel j9"]);

  const already = AbortSignal.abort();
  await assert.rejects(
    callPluginService(late.transport, {
      service: "chat",
      method: "complete",
      signal: already,
    }),
    { name: "AbortError" },
  );
});

test("the plugin API scopes every endpoint to its home and follows the HTTP contract", async () => {
  const requests: Array<{ url: string; method: string; body: unknown }> = [];
  const api = createPluginApi(
    "work",
    async <T>(url: string, init?: RequestInit) => {
      requests.push({
        url,
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (url.startsWith("/api/plugins/services/"))
        return { done: false, jobId: "job 1" } as T;
      if (url.startsWith("/api/plugins/jobs/") && init?.method !== "DELETE")
        return { done: true, result: "ok" } as T;
      return { ok: true } as T;
    },
  );

  await api.list();
  await api.install({
    files: [{ path: "plugin.json", contentBase64: "e30=" }],
  });
  await api.uninstall("acme.demo");
  await api.setEnabled("acme.demo", false);
  await api.restart("acme.demo");
  await api.logs("acme.demo", 7);
  await api.source("acme.demo");
  await api.sourceFile("acme.demo", "ui/app.mjs");
  await api.getConfig("acme.demo");
  await api.setConfig("acme.demo", { mode: "auto" });
  await api.getSecrets("acme.demo");
  await api.setSecrets("acme.demo", { token: "x", old: null });
  await api.toggle("acme.demo", "t1", true);
  await api.statusAction("acme.demo", "t1", "retry");
  assert.equal(
    await api.callService(
      "acme.demo",
      "run",
      { a: 1 },
      { pluginId: "acme.demo" },
    ),
    "ok",
  );
  await api.cancelJob("job 1");
  await api.events("e1:4", 0);
  await api.client("acme.demo");
  await api.asset("acme.demo", "ui/my app.css");
  await api.startFirstMessage({
    threadId: "t1",
    cwd: null,
    model: null,
    effort: null,
    mode: null,
    text: "hi",
    imageCount: 0,
    audioCount: 0,
  });
  await api.readFirstMessage("fm1");
  await api.cancelFirstMessage("fm1");

  assert.deepEqual(
    requests.map(({ method, url }) => `${method} ${url}`),
    [
      "GET /api/plugins?codexHome=work",
      "POST /api/plugins/install?codexHome=work",
      "DELETE /api/plugins/acme.demo?codexHome=work",
      "POST /api/plugins/acme.demo/enabled?codexHome=work",
      "POST /api/plugins/acme.demo/restart?codexHome=work",
      "GET /api/plugins/acme.demo/logs?after=7&codexHome=work",
      "GET /api/plugins/acme.demo/source?codexHome=work",
      "GET /api/plugins/acme.demo/source?path=ui%2Fapp.mjs&codexHome=work",
      "GET /api/plugins/acme.demo/config?codexHome=work",
      "PUT /api/plugins/acme.demo/config?codexHome=work",
      "GET /api/plugins/acme.demo/secrets?codexHome=work",
      "PUT /api/plugins/acme.demo/secrets?codexHome=work",
      "POST /api/plugins/acme.demo/toggle?codexHome=work",
      "POST /api/plugins/acme.demo/status-action?codexHome=work",
      "POST /api/plugins/services/acme.demo/run?waitMs=20000&codexHome=work",
      "GET /api/plugins/jobs/job%201?waitMs=20000&codexHome=work",
      "DELETE /api/plugins/jobs/job%201?codexHome=work",
      "GET /api/plugins/events?since=e1%3A4&waitMs=0&codexHome=work",
      "GET /api/plugins/acme.demo/client?codexHome=work",
      "GET /api/plugins/acme.demo/assets/ui/my%20app.css?codexHome=work",
      "POST /api/plugins/first-message?codexHome=work",
      "GET /api/plugins/first-message/fm1?codexHome=work",
      "POST /api/plugins/first-message/fm1/cancel?codexHome=work",
    ],
  );
  const bodies = Object.fromEntries(
    requests
      .filter((request) => request.body !== undefined)
      .map((request) => [request.url.split("?")[0], request.body]),
  );
  assert.deepEqual(bodies["/api/plugins/acme.demo/enabled"], {
    enabled: false,
  });
  assert.deepEqual(bodies["/api/plugins/acme.demo/config"], {
    config: { mode: "auto" },
  });
  assert.deepEqual(bodies["/api/plugins/acme.demo/secrets"], {
    secrets: { token: "x", old: null },
  });
  assert.deepEqual(bodies["/api/plugins/acme.demo/toggle"], {
    threadId: "t1",
    enabled: true,
  });
  assert.deepEqual(bodies["/api/plugins/acme.demo/status-action"], {
    threadId: "t1",
    actionId: "retry",
  });
  assert.deepEqual(bodies["/api/plugins/services/acme.demo/run"], {
    params: { a: 1 },
    pluginId: "acme.demo",
  });
});

test("plugin API requests keep their home through the local transport", async (t) => {
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    urls.push(input);
    return Response.json({ ok: true });
  });
  await createPluginApi("main").list();
  await createPluginApi("work").restart("acme.demo");
  assert.deepEqual(urls, [
    "/api/plugins?codexHome=main",
    "/api/plugins/acme.demo/restart?codexHome=work",
  ]);
});
