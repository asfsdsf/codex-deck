import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_ORIENTATION_RELEASES_PER_WINDOW,
  ORIENTATION_RECHECK_WINDOW_MS,
  releaseScreenOrientation,
  watchFullscreenOrientation,
} from "../../web/fullscreen-orientation";

class FakeOrientation {
  type = "landscape-primary";
  calls: string[] = [];
  lockResult: () => Promise<void> = () => Promise.resolve();
  private listeners = new Set<() => void>();

  lock(orientation: string): Promise<void> {
    this.calls.push(`lock:${orientation}`);
    return this.lockResult();
  }

  unlock(): void {
    this.calls.push("unlock");
  }

  addEventListener(_type: "change", listener: () => void): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: "change", listener: () => void): void {
    this.listeners.delete(listener);
  }

  turn(type: string): void {
    this.type = type;
    for (const listener of [...this.listeners]) listener();
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}

class FakeDocument {
  visibilityState = "visible";
  fullscreenElement: unknown = {};
  private listeners = new Map<string, Set<() => void>>();

  addEventListener(type: string, listener: () => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener();
  }

  comeBack(): void {
    this.visibilityState = "visible";
    this.dispatch("visibilitychange");
  }

  get listenerCount(): number {
    let count = 0;
    for (const set of this.listeners.values()) count += set.size;
    return count;
  }
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function setup() {
  const document = new FakeDocument();
  const orientation = new FakeOrientation();
  let time = 1000;
  const stop = watchFullscreenOrientation({
    document,
    orientation,
    now: () => time,
  });
  return {
    document,
    orientation,
    stop,
    advance(ms: number) {
      time += ms;
    },
  };
}

test("releasing locks to the orientation the screen has, then unlocks", async () => {
  const orientation = new FakeOrientation();
  assert.equal(await releaseScreenOrientation(orientation), true);
  assert.deepEqual(orientation.calls, ["lock:landscape-primary", "unlock"]);
});

test("a refused lock leaves the orientation alone", async () => {
  const orientation = new FakeOrientation();
  orientation.lockResult = () =>
    Promise.reject(new DOMException("not available", "NotSupportedError"));
  assert.equal(await releaseScreenOrientation(orientation), false);
  assert.deepEqual(orientation.calls, ["lock:landscape-primary"]);
});

test("a lock that never settles is cancelled by the unlock", async () => {
  const orientation = new FakeOrientation();
  orientation.lockResult = () => new Promise<void>(() => {});
  assert.equal(await releaseScreenOrientation(orientation, 5), true);
  assert.deepEqual(orientation.calls, ["lock:landscape-primary", "unlock"]);
});

test("a browser without orientation lock is left alone", async () => {
  assert.equal(await releaseScreenOrientation(undefined), false);
  assert.equal(
    await releaseScreenOrientation({ type: "portrait-primary" }),
    false,
  );
});

test("coming back in full screen hands the rotation back to the phone", async () => {
  const { document, orientation } = setup();
  document.visibilityState = "hidden";
  document.dispatch("visibilitychange");
  assert.deepEqual(orientation.calls, []);

  document.comeBack();
  await flush();
  assert.deepEqual(orientation.calls, ["lock:landscape-primary", "unlock"]);
});

test("coming back outside full screen does nothing", async () => {
  const { document, orientation } = setup();
  document.fullscreenElement = null;
  document.comeBack();
  orientation.turn("portrait-primary");
  await flush();
  assert.deepEqual(orientation.calls, []);
});

test("entering full screen hands the rotation back to the phone", async () => {
  const { document, orientation } = setup();
  document.dispatch("fullscreenchange");
  await flush();
  assert.deepEqual(orientation.calls, ["lock:landscape-primary", "unlock"]);

  orientation.calls = [];
  document.fullscreenElement = null;
  document.dispatch("fullscreenchange");
  await flush();
  assert.deepEqual(orientation.calls, []);
});

test("a turn soon after coming back is handed back too", async () => {
  const { document, orientation, advance } = setup();
  orientation.type = "portrait-primary";
  document.comeBack();
  await flush();

  orientation.calls = [];
  advance(ORIENTATION_RECHECK_WINDOW_MS - 1);
  orientation.turn("landscape-primary");
  await flush();
  assert.deepEqual(orientation.calls, ["lock:landscape-primary", "unlock"]);
});

test("later turns are the user's and are left alone", async () => {
  const { document, orientation, advance } = setup();
  document.comeBack();
  await flush();

  orientation.calls = [];
  advance(ORIENTATION_RECHECK_WINDOW_MS + 1);
  orientation.turn("portrait-primary");
  await flush();
  assert.deepEqual(orientation.calls, []);
});

test("a browser that keeps turning the screen is not fought forever", async () => {
  const { document, orientation } = setup();
  document.comeBack();
  for (let turn = 0; turn < 10; turn += 1) {
    orientation.turn(turn % 2 ? "landscape-primary" : "portrait-primary");
  }
  await flush();
  const unlocks = orientation.calls.filter((call) => call === "unlock");
  assert.equal(unlocks.length, MAX_ORIENTATION_RELEASES_PER_WINDOW);
});

test("stopping removes every listener", () => {
  const { document, orientation, stop } = setup();
  assert.equal(document.listenerCount, 2);
  assert.equal(orientation.listenerCount, 1);
  stop();
  assert.equal(document.listenerCount, 0);
  assert.equal(orientation.listenerCount, 0);
});
