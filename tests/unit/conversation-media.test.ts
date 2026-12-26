import test, { mock } from "node:test";
import assert from "node:assert/strict";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  acquireRemoteMedia,
  ConversationAudio,
  ConversationImage,
} from "../../web/conversation-media";
import { setActiveCodexHomeId } from "../../web/codex-home-scope";

(globalThis as { React?: typeof React }).React = React;

const ref =
  "/api/conversation/s1/media/0123456789abcdef0123456789abcdef?sequence=3";
const dataUrl = `data:image/png;base64,${Buffer.from("png bytes").toString("base64")}`;

test("message media by address load from the address, inline media as they are", () => {
  const image = (src: string) =>
    renderToStaticMarkup(createElement(ConversationImage, { src, alt: "x" }));
  assert.match(
    image(dataUrl),
    new RegExp(`src="${dataUrl.replace(/[+/]/g, "\\$&")}"`),
  );
  assert.match(
    image(ref),
    /src="\/api\/conversation\/s1\/media\/0123456789abcdef0123456789abcdef\?sequence=3"/,
  );
  assert.match(
    renderToStaticMarkup(
      createElement(ConversationAudio, { src: ref, controls: true }),
    ),
    /<audio controls="" src="\/api\/conversation\/s1\/media\/[0-9a-f]{32}\?sequence=3"/,
  );

  // Another Codex home's page asks that home for it.
  setActiveCodexHomeId("work");
  try {
    assert.match(image(ref), /sequence=3&amp;codexHome=work"/);
  } finally {
    setActiveCodexHomeId("main");
  }
});

test("a remote media item loads once while shown and is freed a while after", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const revoked: string[] = [];
  const revoke = mock.method(URL, "revokeObjectURL", (url: string) => {
    revoked.push(url);
  });
  try {
    let loads = 0;
    const load = async () => {
      loads += 1;
      return dataUrl;
    };

    const first = acquireRemoteMedia("main\nA", load);
    const second = acquireRemoteMedia("main\nA", load);
    const url = await first.url;
    assert.equal(await second.url, url);
    assert.equal(loads, 1);
    assert.match(url, /^blob:/);
    assert.equal(await (await fetch(url)).text(), "png bytes");

    // Still shown by one viewer: nothing is freed.
    first.release();
    first.release();
    mock.timers.tick(120_000);
    assert.deepEqual(revoked, []);

    // Shown again within the keep time: the same blob, no new load.
    second.release();
    mock.timers.tick(30_000);
    const third = acquireRemoteMedia("main\nA", load);
    assert.equal(await third.url, url);
    assert.equal(loads, 1);
    third.release();
    mock.timers.tick(60_000);
    assert.deepEqual(revoked, [url]);

    // Once freed, the next viewer loads it again.
    const fourth = acquireRemoteMedia("main\nA", load);
    assert.notEqual(await fourth.url, url);
    assert.equal(loads, 2);
    fourth.release();
    mock.timers.tick(60_000);
  } finally {
    revoke.mock.restore();
    mock.timers.reset();
  }
});

test("remote media arriving after eviction releases its own URL and leaves a new viewer intact", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const revoked: string[] = [];
  t.mock.method(URL, "revokeObjectURL", (url: string) => revoked.push(url));
  let finish!: (value: string) => void;
  const first = acquireRemoteMedia(
    "slow",
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  first.release();
  t.mock.timers.tick(60_000);
  const current = acquireRemoteMedia("slow", async () => dataUrl);
  const currentUrl = await current.url;
  finish(dataUrl);
  const oldUrl = await first.url;
  assert.notEqual(currentUrl, oldUrl);
  assert.deepEqual(revoked, [oldUrl]);
  current.release();
  t.mock.timers.tick(60_000);
  assert.deepEqual(revoked, [oldUrl, currentUrl]);
});

test("a failed remote media load is tried again by the next viewer", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let attempt = 0;
    const load = async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("relay down");
      return dataUrl;
    };
    const failed = acquireRemoteMedia("main\nB", load);
    await assert.rejects(failed.url, /relay down/);
    failed.release();
    const retried = acquireRemoteMedia("main\nB", load);
    assert.match(await retried.url, /^blob:/);
    assert.equal(attempt, 2);
    retried.release();
    mock.timers.tick(60_000);
  } finally {
    mock.timers.reset();
  }
});
