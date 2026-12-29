(dispatch, emit) => {
  const call = async (method, params = {}) => {
    const reply = JSON.parse(dispatch(JSON.stringify({ method, params })));
    if (reply.error) throw Error(reply.error);
    return reply.result;
  };
  const images = new WeakMap();
  const inspect = (...values) => {
    for (const value of values) {
      const image = images.get(value);
      if (image) emit(JSON.stringify(image));
      else
        emit(
          JSON.stringify({
            type: "text",
            text:
              typeof value === "string"
                ? value
                : (JSON.stringify(value, null, 2) ?? String(value)),
          }),
        );
    }
  };
  const snapshots = new Map();
  function surface(target) {
    const key = target.windowId ?? target.appHandle;
    const send = (method, args = {}) => call(method, { ...args, ...target });
    function element(elementId) {
      const snapshotId = snapshots.get(key);
      if (!snapshotId)
        throw Error("Read getAccessibilityTree() on this surface first.");
      if (typeof elementId !== "string" || !elementId)
        throw Error("Expected an element ID string.");
      return { snapshotId, elementId };
    }
    function point(p) {
      if (Array.isArray(p) && p.length === 2) return { x: p[0], y: p[1] };
      return element(p);
    }
    const common = {
      ...target,
      show: () => send("show"),
      async getAccessibilityTree(options) {
        snapshots.delete(key);
        const state = await send("getState", options);
        snapshots.set(key, state.snapshotId);
        return state.tree;
      },
      listActions: (id) => send("listActions", element(id)),
      getActionSchema: (action) => call("getActionSchema", { action }),
      performAction: (id, action, argument) =>
        send("performAction", { ...element(id), action, argument }),
      invoke: (id) => send("invoke", element(id)),
      setValue: (id, value) => send("setValue", { ...element(id), value }),
      selectText: (id, text, options) =>
        send("selectText", { ...options, ...element(id), text }),
      typeText: (text) => send("typeText", { text }),
      paste: (text, options) =>
        send("paste", { format: options?.format, text }),
      pressKey: (key, modifiers = [], options) =>
        send("pressKey", {
          key,
          modifiers,
          useSystemInput: options?.useSystemInput,
        }),
      sendKeyEvent: (key, direction, options) =>
        send("sendKeyEvent", {
          key,
          direction,
          useSystemInput: options?.useSystemInput,
        }),
    };
    if (!target.windowId)
      return Object.freeze({
        ...common,
        launch: () => send("launchApp"),
        activate: () => send("activate"),
        getWindows: () => send("listWindows"),
        async getWindow(windowId) {
          if (typeof windowId !== "string" || !windowId)
            throw Error("Choose a windowId from getWindows().");
          return surface({ ...target, windowId });
        },
      });
    return Object.freeze({
      ...common,
      getNotifications: (options) => send("getNotifications", options),
      async getScreenshot() {
        const { width, height, mimeType, data, captureMethod } =
          await send("screenshot");
        const value = Object.freeze({ width, height, mimeType, captureMethod });
        images.set(value, { type: "image", data, mimeType });
        return value;
      },
      mouseMove: (p, options) => send("mouseMove", { ...options, ...point(p) }),
      toggleMouse: (mouseButton, direction, options) =>
        send("toggleMouse", {
          mouseButton,
          direction,
          useSystemInput: options?.useSystemInput,
        }),
      click: (p, options) => send("click", { ...options, ...point(p) }),
      scroll: (options) => send("scroll", options),
      drag: ([fromX, fromY], [toX, toY], options) =>
        send("drag", { ...options, fromX, fromY, toX, toY }),
    });
  }
  const cua = Object.freeze({
    getCapabilities: () => call("getCapabilities"),
    getDesktopActivity: () => call("getDesktopActivity"),
    waitForIdle: (options) => call("waitForIdle", options),
    listApps: () => call("listApps"),
    findApps: (query = null) => call("findApps", { query }),
    getState: async () => ({ apps: await call("listApps"), browsers: [] }),
    async getApp(selector) {
      const { appHandle } = await call("getApp", { selector });
      return surface({ appHandle });
    },
  });
  Object.defineProperties(globalThis, {
    cua: { value: cua },
    inspect: { value: inspect },
    console: { value: Object.freeze({ log: inspect }) },
  });
};
