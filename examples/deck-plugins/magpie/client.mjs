const PANE_ID = "magpie";

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

function button(label, onClick, disabled = false) {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = label;
  element.disabled = disabled;
  element.addEventListener("click", onClick);
  return element;
}

function style(root) {
  const sheet = document.createElement("style");
  sheet.textContent = `
    :host { color: var(--deck-fg, #202124); font: 13px/1.45 system-ui, sans-serif; }
    .wrap { display: grid; gap: 14px; padding: 16px; }
    .title { font-size: 16px; font-weight: 650; }
    .muted { color: var(--deck-muted-fg, #6b7280); }
    .status { display: flex; align-items: center; gap: 8px; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #9ca3af; }
    .dot.ok { background: #16a34a; }
    .dot.bad { background: #dc2626; }
    .row { display: grid; gap: 6px; }
    label { font-weight: 600; }
    select, input { box-sizing: border-box; width: 100%; min-height: 34px; padding: 6px 8px;
      border: 1px solid var(--deck-border, #d1d5db); border-radius: 6px;
      background: var(--deck-input, #fff); color: inherit; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; }
    button { min-height: 32px; padding: 6px 10px; border: 1px solid var(--deck-border, #d1d5db);
      border-radius: 6px; background: var(--deck-control, #fff); color: inherit; cursor: pointer; }
    button:disabled { cursor: default; opacity: .55; }
    .primary { background: var(--deck-accent, #2563eb); border-color: var(--deck-accent, #2563eb); color: #fff; }
    .message { min-height: 20px; }
  `;
  root.append(sheet);
}

function mountPane(ctx, el, props) {
  const root = el.attachShadow({ mode: "open" });
  style(root);
  const wrap = document.createElement("div");
  wrap.className = "wrap";
  root.append(wrap);
  let current = props.context;
  let models = [];

  const render = async () => {
    wrap.replaceChildren();
    const title = document.createElement("div");
    title.className = "title";
    title.textContent = "Magpie";
    wrap.append(title);

    const status = document.createElement("div");
    status.className = "status muted";
    status.textContent = "Checking gateway...";
    wrap.append(status);

    const message = document.createElement("div");
    message.className = "message muted";
    wrap.append(message);
    try {
      const [gateway, selected] = await Promise.all([
        ctx.server.call("status"),
        ctx.server.call("currentConfig"),
      ]);
      const dot = document.createElement("span");
      dot.className = `dot ${gateway.running ? "ok" : "bad"}`;
      status.replaceChildren(
        dot,
        document.createTextNode(
          gateway.running
            ? `Connected · ${gateway.modelCount} model(s)`
            : "Magpie is unavailable",
        ),
      );
      message.textContent = `${current.homeId}: ${selected.modelProvider === "magpie" ? selected.model || "No model selected" : "Codex is using another provider"}`;

      const field = document.createElement("div");
      field.className = "row";
      const label = document.createElement("label");
      label.textContent = "Magpie model";
      const select = document.createElement("select");
      select.add(new Option("Refresh model list", ""));
      if (gateway.running) {
        models = await ctx.server.call("models");
        for (const model of models) select.add(new Option(model.name, model.id));
      }
      select.value = selected.modelProvider === "magpie" ? selected.model || "" : "";
      field.append(label, select);
      wrap.append(field);

      const actions = document.createElement("div");
      actions.className = "actions";
      actions.append(
        button("Refresh", () => void render()),
        button(
          "Use this model",
          async () => {
            if (!select.value) return;
            try {
              await ctx.server.call("configure", { model: select.value });
              message.textContent = `Configured ${select.value} for ${current.homeId}.`;
              ctx.notify.toast({ tone: "success", message: "Codex provider updated." });
            } catch (error) {
              message.textContent = errorText(error);
            }
          },
          !select.value,
        ),
      );
      wrap.append(actions);
      const settingsButton = button("Magpie settings", () => ctx.navigate.settings("magpie"));
      wrap.append(settingsButton);
    } catch (error) {
      status.textContent = "Could not read Magpie status";
      message.textContent = errorText(error);
    }
  };

  const offPush = ctx.events.onPush("changed", () => void render());
  const offResync = ctx.events.onResync(() => void render());
  void render();
  return {
    update(next) {
      current = next.context;
      void render();
    },
    dispose() {
      offPush();
      offResync();
      root.replaceChildren();
    },
  };
}

function mountSettings(ctx, el, props) {
  const root = el.attachShadow({ mode: "open" });
  style(root);
  const wrap = document.createElement("div");
  wrap.className = "wrap";
  root.append(wrap);
  const title = document.createElement("div");
  title.className = "title";
  title.textContent = "Magpie settings";
  wrap.append(title);

  const urlField = document.createElement("div");
  urlField.className = "row";
  const urlLabel = document.createElement("label");
  urlLabel.textContent = "Gateway URL";
  const url = document.createElement("input");
  url.type = "url";
  url.placeholder = "http://127.0.0.1:3425";
  urlField.append(urlLabel, url);

  const keyField = document.createElement("div");
  keyField.className = "row";
  const keyLabel = document.createElement("label");
  keyLabel.textContent = "Gateway key";
  const key = document.createElement("input");
  key.type = "password";
  key.autocomplete = "new-password";
  key.placeholder = "Leave blank to keep the saved key";
  keyField.append(keyLabel, key);

  const status = document.createElement("div");
  status.className = "message muted";
  const save = button("Save settings", async () => {
    save.disabled = true;
    try {
      await ctx.server.call("saveSettings", { baseUrl: url.value, apiKey: key.value });
      key.value = "";
      props.setDirty(false);
      status.textContent = "Saved.";
    } catch (error) {
      status.textContent = errorText(error);
    } finally {
      save.disabled = false;
    }
  });
  save.className = "primary";
  const clear = button("Clear saved key", async () => {
    clear.disabled = true;
    try {
      await ctx.server.call("saveSettings", { baseUrl: url.value, clearApiKey: true });
      status.textContent = "Saved key cleared.";
      props.setDirty(false);
    } catch (error) {
      status.textContent = errorText(error);
    } finally {
      clear.disabled = false;
    }
  });
  wrap.append(urlField, keyField, save, clear, status);

  const dirty = () => props.setDirty(true);
  url.addEventListener("input", dirty);
  key.addEventListener("input", dirty);
  ctx.server.call("getSettings").then((settings) => {
    url.value = settings.baseUrl;
    status.textContent = settings.hasApiKey
      ? "A gateway key is saved."
      : "No gateway key is saved.";
    props.setDirty(false);
  }).catch((error) => { status.textContent = errorText(error); });

  return { dispose() { root.replaceChildren(); } };
}

export default {
  apply(ctx) {
    ctx.panes.register("right", {
      id: PANE_ID,
      title: "Magpie",
      description: "Magpie models and gateway status",
      icon: "bird",
      order: 80,
      isolation: "none",
      component: { mount: (el, props) => mountPane(ctx, el, props) },
    });
    ctx.settings.register({
      id: PANE_ID,
      title: "Magpie",
      description: "Configure the Magpie gateway used by Codex homes.",
      icon: "bird",
      isolation: "none",
      component: { mount: (el, props) => mountSettings(ctx, el, props) },
    });
    ctx.commands.register({
      id: PANE_ID,
      title: "Magpie",
      description: "Open Magpie models and gateway status",
      run: () => ctx.navigate.pane("right", PANE_ID),
    });
  },
};
