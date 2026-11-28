import assert from "node:assert/strict";
import test from "node:test";
import { PluginError } from "../../api/plugins/errors";
import {
  FIRST_MESSAGE_JOB_TTL_MS,
  FirstMessageJobs,
} from "../../api/plugins/first-message";
import type {
  FirstMessageJobResponse,
  FirstMessageStartRequest,
} from "../../api/plugins/http-types";
import { createTestHarness } from "../../api/plugins/testing";
import type {
  FirstMessageDraft,
  PluginDefinition,
  TransformMeta,
} from "../../api/plugins/types";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const request = (
  overrides: Partial<FirstMessageStartRequest> = {},
): FirstMessageStartRequest => ({
  threadId: "thread-1",
  cwd: "/work",
  model: "gpt-test",
  effort: null,
  mode: null,
  text: "hello",
  imageCount: 1,
  audioCount: 0,
  ...overrides,
});

function gate() {
  let open: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

function transformer(
  fn: (
    draft: FirstMessageDraft,
    meta: TransformMeta,
  ) => FirstMessageDraft | void | Promise<FirstMessageDraft | void>,
  options: { order?: number; label?: string } = {},
): PluginDefinition {
  return {
    apply(ctx) {
      ctx.transform("session/before-first-message", fn, options);
    },
  };
}

async function until(
  read: () => FirstMessageJobResponse,
  done: (job: FirstMessageJobResponse) => boolean,
): Promise<FirstMessageJobResponse> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const job = read();
    if (done(job)) return job;
    await wait(5);
  }
  throw new Error(
    `Job did not reach the expected state: ${JSON.stringify(read())}`,
  );
}

test("no transforms: start returns no job", async (t) => {
  const h = await createTestHarness({ apply() {} });
  t.after(() => h.dispose());
  const jobs = new FirstMessageJobs(h.host);
  assert.deepEqual(jobs.start(request()), { jobId: null, chain: [] });
});

test("the chain runs in order with step and progress, and the result is claimed once", async (t) => {
  const slow = gate();
  const seen: FirstMessageDraft[] = [];
  const h = await createTestHarness(
    transformer(
      async (draft, meta) => {
        seen.push({ ...draft });
        meta.progress("Choosing a prompt");
        await slow.promise;
        return {
          ...draft,
          text: `${draft.text} +late`,
          context: [...draft.context, "  context from late  ", "   "],
          baseInstructions: "You are a test.",
        };
      },
      { order: 10, label: "Late plugin" },
    ),
    {
      id: "late",
      builtin: true,
      plugins: [
        {
          id: "early",
          definition: transformer((draft) => ({
            ...draft,
            text: `${draft.text} +early`,
          })),
        },
        {
          id: "observer",
          definition: transformer(() => undefined, { order: 5 }),
        },
      ],
    },
  );
  t.after(() => h.dispose());
  const jobs = new FirstMessageJobs(h.host);
  const started = jobs.start(request());
  assert.ok(started.jobId);
  assert.deepEqual(started.chain, [
    { pluginId: "early", label: null },
    { pluginId: "observer", label: null },
    { pluginId: "late", label: "Late plugin" },
  ]);
  const jobId = started.jobId!;

  const running = await until(
    () => jobs.read(jobId),
    (job) => job.progress === "Choosing a prompt",
  );
  assert.equal(running.state, "running");
  assert.deepEqual(running.step, { pluginId: "late", label: "Late plugin" });
  assert.equal(running.result, null);
  assert.equal(jobs.claim(jobId, "thread-1"), null);
  assert.equal(seen[0].text, "hello +early");
  assert.equal(seen[0].originalText, "hello");
  assert.equal(seen[0].cwd, "/work");
  assert.equal(seen[0].imageCount, 1);

  slow.open();
  const done = await until(
    () => jobs.read(jobId),
    (job) => job.state !== "running",
  );
  assert.deepEqual(done, {
    state: "done",
    step: null,
    progress: null,
    result: {
      text: "hello +early +late",
      context: ["context from late"],
      baseInstructions: "You are a test.",
      applied: ["early", "late"],
    },
    error: null,
  });
  assert.equal(jobs.claim(jobId, "another-thread"), null);
  assert.deepEqual(jobs.claim(jobId, "thread-1"), done.result);
  assert.equal(jobs.claim(jobId, "thread-1"), null);
  // Reading still works after the claim.
  assert.equal(jobs.read(jobId).state, "done");
});

test("a failing listener is skipped and an invalid draft fails the job", async (t) => {
  const h = await createTestHarness(
    transformer(() => ({ text: "" }) as unknown as FirstMessageDraft, {
      order: 2,
    }),
    {
      id: "broken",
      builtin: true,
      plugins: [
        {
          id: "throws",
          definition: transformer(() => {
            throw new Error("boom");
          }),
        },
      ],
    },
  );
  t.after(() => h.dispose());
  const jobs = new FirstMessageJobs(h.host);
  const { jobId } = jobs.start(request());
  const failed = await until(
    () => jobs.read(jobId!),
    (job) => job.state !== "running",
  );
  assert.equal(failed.state, "failed");
  assert.match(failed.error ?? "", /invalid text/);
  assert.equal(failed.result, null);
  assert.equal(jobs.claim(jobId!, "thread-1"), null);
  assert.ok(h.logs("throws").some((entry) => entry.message.startsWith("boom")));
});

test("cancel aborts the running listener and the job cannot be claimed", async (t) => {
  let signal: AbortSignal | null = null;
  const h = await createTestHarness(
    transformer(
      (draft, meta) =>
        new Promise<FirstMessageDraft>((resolve) => {
          signal = meta.signal;
          meta.signal.addEventListener("abort", () => resolve(draft));
        }),
    ),
    { builtin: true },
  );
  t.after(() => h.dispose());
  const jobs = new FirstMessageJobs(h.host);
  const { jobId } = jobs.start(request());
  await until(
    () => jobs.read(jobId!),
    () => signal !== null,
  );
  const canceled = jobs.cancel(jobId!);
  assert.equal(canceled.state, "canceled");
  assert.equal(signal!.aborted, true);
  await wait(10);
  assert.equal(jobs.read(jobId!).state, "canceled");
  assert.equal(jobs.claim(jobId!, "thread-1"), null);
  assert.equal(jobs.cancel("unknown").state, "canceled");
});

test("jobs expire after five minutes and are capped", async (t) => {
  let clock = 1_000_000;
  const hold = gate();
  const h = await createTestHarness(
    transformer(async (draft) => {
      await hold.promise;
      return draft;
    }),
    { builtin: true },
  );
  t.after(() => {
    hold.open();
    return h.dispose();
  });
  const jobs = new FirstMessageJobs(h.host, { now: () => clock, maxJobs: 2 });
  const first = jobs.start(request()).jobId!;
  jobs.start(request({ threadId: "thread-2" }));
  assert.throws(
    () => jobs.start(request({ threadId: "thread-3" })),
    (error: unknown) => error instanceof PluginError && error.code === "busy",
  );
  hold.open();
  await until(
    () => jobs.read(first),
    (job) => job.state === "done",
  );
  clock += FIRST_MESSAGE_JOB_TTL_MS - 1;
  assert.equal(jobs.read(first).state, "done");
  clock += 2;
  assert.throws(
    () => jobs.read(first),
    (error: unknown) =>
      error instanceof PluginError && error.code === "not-found",
  );
  assert.equal(jobs.claim(first, "thread-1"), null);
  // Expired jobs free their slots.
  assert.ok(jobs.start(request({ threadId: "thread-4" })).jobId);
});

test("start validates the request", async (t) => {
  const h = await createTestHarness(
    transformer((draft) => draft),
    {
      builtin: true,
    },
  );
  t.after(() => h.dispose());
  const jobs = new FirstMessageJobs(h.host);
  const invalid = (error: unknown) =>
    error instanceof PluginError && error.code === "invalid-input";
  assert.throws(() => jobs.start(request({ text: "   " })), invalid);
  assert.throws(() => jobs.start(request({ threadId: "" })), invalid);
  assert.throws(() => jobs.start(request({ imageCount: -1 })), invalid);
  assert.throws(
    () => jobs.start(request({ text: "x".repeat(300 * 1024) })),
    invalid,
  );
  assert.throws(
    () =>
      jobs.start({
        ...request(),
        cwd: 5,
      } as unknown as FirstMessageStartRequest),
    invalid,
  );
});
