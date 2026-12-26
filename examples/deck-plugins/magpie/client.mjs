const template = `
<style>
  * { box-sizing: border-box; min-width: 0; }
  main { display: grid; gap: 16px; padding: 16px min(16px, 5%); color: var(--deck-fg);
    font: calc(13px * var(--deck-font-scale, 1))/1.5 var(--deck-font-sans, system-ui);
    overflow-wrap: anywhere; container-type: inline-size; }
  header, .row { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  header div, .row div { flex: 1 1 9rem; }
  section { display: grid; gap: 9px; }
  h2, p { margin: 0; }
  h2 { font-size: 1.25em; letter-spacing: -.015em; font-weight: 600; }
  strong, label, button { font-weight: 550; }
  .muted, small { color: var(--deck-fg-muted); font-weight: 400; }
  small { font-size: .93em; }
  code { font: .94em/1.5 var(--deck-font-mono, monospace); }
  .card { border: 1px solid var(--deck-border); border-radius: var(--deck-radius, 8px);
    background: var(--deck-surface-subtle); padding: 12px; }
  button, input, select { display: block; font: inherit; color: inherit; background: var(--deck-surface);
    border: 1px solid var(--deck-border); border-radius: var(--deck-radius, 6px);
    min-height: 38px; padding: 7px 11px; max-width: 100%; }
  select, input { width: 100%; font-weight: 400; margin-top: 5px; background: var(--deck-bg); text-overflow: ellipsis; }
  button { cursor: pointer; font-weight: 550; }
  button:disabled { opacity: .55; cursor: default; }
  button:not(:disabled):hover { border-color: var(--deck-accent); }
  button.primary { background: var(--deck-accent); color: var(--deck-accent-fg); border-color: transparent; }
  button.primary:not(:disabled):hover { filter: brightness(.94); }
  :focus-visible { outline: 2px solid var(--deck-accent); outline-offset: 2px; }
  .pair { display: grid; grid-template-columns: auto 1fr; gap: 8px; }
  #session, #live { border-top: 1px solid var(--deck-border); padding-top: 12px; }
  #facts { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  #facts span { background: var(--deck-surface-subtle); padding: 3px 8px; border-radius: 6px; font-size: .92em; }
  #confirm { border-color: var(--deck-accent); }
  [role=alert] { color: var(--deck-danger); }
  [hidden], p:empty, #facts:empty { display: none; }
  @container (max-width: 285px) { .pair { grid-template-columns: 1fr; } }
  @container (max-width: 210px) { .card, button, input, select { padding: 6px; } }
  @media (pointer: coarse) { button, input, select { min-height: 44px; } input, select { font-size: 16px; } }
</style>
<main aria-label="Magpie">
  <header>
    <div><small id="kind"></small><h2 id="home"></h2></div>
    <button id="refresh">Refresh</button>
  </header>
  <section class="card" id="defaults" hidden>
    <div class="row">
      <div><small id="scope"></small><p><strong id="default"></strong></p><p id="route" class="muted"></p></div>
      <button id="restore" hidden></button>
    </div>
    <p id="live" hidden></p>
  </section>
  <p role="alert" id="error"></p>
  <p role="status" id="status"></p>
  <section id="picker" hidden>
    <label>Filter models<input type="search" id="search" placeholder="Name, provider or model ID" autocomplete="off" spellcheck="false"></label>
    <label><span id="modelLabel"></span><select id="model"></select></label>
    <code id="slug"></code>
    <div id="facts"></div>
    <p id="availability" class="muted"></p>
    <button id="use" class="primary" hidden>Use in this session</button>
    <button id="save"></button>
  </section>
  <section class="card" id="confirm" hidden>
    <strong id="question"></strong><p id="preview"></p>
    <div class="pair"><button id="cancel">Cancel</button><button id="apply" class="primary"></button></div>
  </section>
  <section id="session" hidden>
    <label id="project">Project folder<input id="cwd" placeholder="Absolute path on the Deck machine" spellcheck="false" autocomplete="off"></label>
    <code id="folder" class="muted"></code>
    <button id="start">New session with this model</button>
    <p id="note" class="muted"></p>
  </section>
  <small id="gateway"></small>
</main>`;

// Deck's createSession starts a thread with a model, but its composer normally
// keeps the tab's previous choice and sends that on the first turn. Use the
// composer's own callbacks, leaving message handling entirely to Deck.
function connectComposer(ctx) {
  let pending, active, card, changedHome;
  const choices = new Map();
  const listeners = new Set();
  const draftCwd = (origin) =>
    card?.sessionId === null && card.context.origin === origin
      ? card.context.cwd
      : null;
  const notify = () => listeners.forEach((listener) => listener());
  function observe(props, owner) {
    const { context, sessionId } = props;
    if (
      context?.homeKind !== "codex" ||
      props.defaultExpanded || // The separate assistant window has its own card.
      (sessionId === null && ctx.app.state.get().centerView !== "session") ||
      sessionId === undefined ||
      context.threadId !== sessionId ||
      typeof props.onModel !== "function" ||
      typeof props.onEffort !== "function"
    )
      return;
    const { selectedModelId, selectedEffort, onModel, onEffort } = props;
    const previousCwd = draftCwd(context.origin);
    card = {
      owner,
      context,
      sessionId,
      selectedModelId,
      selectedEffort,
      onModel,
      onEffort,
    };
    if (previousCwd !== draftCwd(context.origin)) notify();
    let applying = false;
    if (
      pending &&
      context.origin === pending.origin &&
      (sessionId === null) === pending.draft &&
      !pending.existing.has(sessionId)
    ) {
      if (
        Date.now() < pending.until &&
        (pending.draft || !pending.cwd || context.cwd === pending.cwd)
      ) {
        choices.set(sessionId, {
          model: pending.model,
          effort: pending.effort,
          ...(pending.draft ? { existing: pending.existing } : {}),
        });
        applying = true;
      }
      pending = null;
    }
    // Newer Deck builds create a thread on the first send. Carry the draft's
    // selection into that thread, but never onto a previously open session.
    if (sessionId && choices.has(null)) {
      const { existing, model, effort } = choices.get(null);
      choices.delete(null);
      if (!existing.has(sessionId) && !choices.has(sessionId))
        choices.set(sessionId, { model, effort });
    }
    if (!applying && active?.id === sessionId) {
      // The user can always override either picker in Deck.
      if (
        props.selectedModelId !== active.model ||
        props.selectedEffort !== active.effort
      ) {
        choices.delete(sessionId);
        active = null;
      }
      return;
    }
    const before = active?.before ?? {
      model: props.selectedModelId,
      effort: props.selectedEffort,
    };
    const choice = choices.get(sessionId);
    if (!choice && !active) return;
    active = choice
      ? {
          id: sessionId,
          model: choice.model || "",
          effort: choice.effort || "",
          before,
        }
      : null;
    const desired = active ?? before;
    if (props.selectedModelId !== desired.model) props.onModel(desired.model);
    if (props.selectedEffort !== desired.effort) props.onEffort(desired.effort);
  }
  ctx.components.register("conversation.composer-card", {
    component: {
      mount(el, props) {
        const dispose = props.renderNext(el);
        const update = (next) => observe(next, el);
        update(props);
        return {
          update,
          dispose() {
            if (card?.owner === el) {
              card = null;
              notify();
            }
            dispose();
          },
        };
      },
    },
  });

  function capture(input) {
    const { origin, sessions, selectedSessionId } = ctx.app.state.get();
    const existing = new Set(sessions.map((s) => s.id));
    if (selectedSessionId) existing.add(selectedSessionId);
    const { model, effort, cwd } = input;
    return {
      origin,
      existing,
      draft: input.draft === true,
      model,
      effort,
      cwd,
    };
  }

  function applyChoice(choice) {
    pending = { ...choice, until: Date.now() + 5000 };
    if (card) observe(card, card.owner);
  }

  async function open(create, input) {
    const choice = capture(input);
    const ok = await create(input);
    if (ok && !ctx.signal.aborted && ctx.context.get().origin === choice.origin)
      applyChoice(choice);
    return ok;
  }

  // The shell loads config defaults once per home. After an explicit change,
  // ordinary New actions in an already-open tab also need the fresh defaults.
  ctx.events.onPush("changed", ({ origin, defaultsChanged }) => {
    if (defaultsChanged) changedHome = origin;
  });
  ctx.app.register({
    actions(next) {
      return {
        async createSession(input = {}) {
          const { origin, homeKind } = ctx.context.get();
          if (
            homeKind !== "codex" ||
            input.model !== undefined ||
            input.select === false
          )
            return next.createSession(input);
          const manual = active?.before ?? {
            model: card?.selectedModelId,
            effort: card?.selectedEffort,
          };
          if (changedHome === origin && !manual.model) {
            const cwd = input.cwd || ctx.context.get().cwd;
            const defaults = await ctx.server
              .call(cwd ? "prepareSession" : "inspect", { origin, cwd })
              .catch(() => null);
            if (ctx.signal.aborted || ctx.context.get().origin !== origin)
              return false;
            if (!defaults) return next.createSession(input);
            return open(next.createSession, {
              ...input,
              model: defaults.model,
              effort: input.effort ?? (manual.effort || defaults.effort),
            });
          }
          return next.createSession(
            active
              ? {
                  ...input,
                  model: manual.model || null,
                  effort: manual.effort || null,
                }
              : input,
          );
        },
      };
    },
  });
  return {
    draftCwd,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    open: (input) => open(ctx.app.actions.createSession, input),
    useDraft(input) {
      if (draftCwd(ctx.context.get().origin) !== input.cwd)
        throw new Error("The draft changed. Check the project and try again.");
      applyChoice(capture({ ...input, draft: true }));
    },
  };
}

function mount(ctx, el, props, composer) {
  el.innerHTML = template;
  const ui = Object.fromEntries(
    [...el.querySelectorAll("[id]")].map((node) => [node.id, node]),
  );
  let current = props;
  let home, catalog, read, action, pending;
  const visible = () => current.active && current.context.visible;
  const agent = () => current.context.homeKind === "agent";
  const draft = () =>
    !agent() &&
    !current.context.threadId &&
    !current.context.workflowKey &&
    composer.draftCwd(current.context.origin);
  const cwd = () => draft() || current.context.cwd || ui.cwd.value.trim();
  const selected = () =>
    catalog?.models.find((row) => row.id === ui.model.value);
  const offered = (model) => home?.available?.includes(model?.id);

  function render() {
    const isAgent = agent();
    const model = selected();
    const busy = Boolean(action || read);
    const saved =
      model && home?.model === model.id && (isAgent || home.connected);
    ui.home.textContent = home?.label || current.context.origin;
    ui.kind.textContent = isAgent ? "Agent home" : "Codex home";
    ui.refresh.disabled = busy;
    ui.defaults.hidden = !home;
    ui.scope.textContent = isAgent ? "Magpie preference" : "Home default";
    ui.default.textContent =
      home?.model || (isAgent ? "No saved model" : "Codex default");
    ui.route.textContent = isAgent
      ? "Used when you open this picker"
      : [
          home?.connected ? "Via Magpie" : home?.provider,
          home?.effort && home.effort + " effort",
        ]
          .filter(Boolean)
          .join(" · ");
    ui.restore.hidden = isAgent ? !home?.model : !home?.restore;
    ui.restore.textContent = isAgent ? "Clear preference" : "Restore defaults";
    ui.restore.disabled = busy || !!pending;
    ui.live.hidden = !isAgent || !home?.open;
    ui.live.textContent =
      isAgent && home?.open
        ? "Session · " + (home.currentModel || home.current || "Agent default")
        : "";
    ui.gateway.textContent = catalog
      ? catalog.gateway + " · " + catalog.models.length + " models"
      : "";
    ui.picker.hidden = !catalog?.models.length;
    ui.search.disabled = busy || !!pending;
    ui.model.disabled = busy || !!pending || !model;
    ui.modelLabel.textContent = isAgent ? "Agent model" : "Codex model";
    ui.slug.textContent = model?.id ?? "";
    const facts = [
      model?.provider,
      model?.context && model.context.toLocaleString() + " tokens",
      model?.efforts?.length && "Effort · " + model.efforts.join(", "),
    ];
    ui.facts.replaceChildren(
      ...facts.filter(Boolean).map((value) => {
        const span = document.createElement("span");
        span.textContent = value;
        return span;
      }),
    );
    ui.availability.textContent = "";
    if (isAgent && model && home) {
      ui.availability.textContent = !home.open
        ? "Open a session to see which models this agent offers."
        : !offered(model)
          ? "This session does not offer this Magpie model. Connect the agent in Magpie and reopen the session."
          : !home.idle
            ? "Wait for an idle agent, then refresh."
            : home.currentModel === model.id
              ? "In use in this session."
              : "Available in this session.";
    }
    ui.use.hidden = !isAgent || !home?.open || !!pending;
    ui.use.disabled =
      busy || !home?.idle || !offered(model) || home.currentModel === model?.id;
    ui.save.hidden = !!pending;
    ui.save.disabled = busy || !model || !home || saved;
    ui.save.textContent = isAgent
      ? saved
        ? "Preference saved"
        : "Save preference"
      : saved
        ? "Current home default"
        : "Set home default";
    ui.save.classList.toggle("primary", !isAgent && !home?.connected);
    ui.confirm.hidden = !pending;
    ui.apply.disabled = ui.cancel.disabled = busy;
    ui.session.hidden = !!pending || !home || !catalog?.models.length;
    ui.project.hidden = !!(draft() || current.context.cwd);
    ui.folder.textContent = draft() || current.context.cwd || "";
    ui.start.textContent = draft()
      ? "Use in this draft"
      : "New session with this model";
    ui.cwd.disabled = busy;
    const ready = isAgent
      ? !home?.open || offered(model)
      : home?.projectConnected;
    ui.start.disabled = busy || !model || !ready || !cwd();
    ui.start.classList.toggle("primary", !isAgent && !!ready);
    ui.note.textContent = isAgent
      ? "A new session uses the model only if the agent offers it. No message is sent."
      : !home?.connected
        ? "Set a Magpie default to connect this home. Existing sessions keep their provider."
        : !home.projectConnected
          ? "This project overrides the home provider. Check its Codex settings."
          : draft()
            ? "Keeps your draft and checkout. The home default stays the same."
            : "Opens an empty session. The home default stays the same.";
  }

  function filter(preferred = ui.model.value) {
    const query = ui.search.value.trim().toLowerCase();
    const models = (catalog?.models ?? []).filter((m) =>
      [m.label, m.id, m.provider].join(" ").toLowerCase().includes(query),
    );
    // Advertised choices come first. Other models can still be saved for later.
    if (home?.open)
      models.sort((a, b) => Number(offered(b)) - Number(offered(a)));
    ui.model.replaceChildren(
      ...models.map(
        (m) =>
          new Option(
            [
              offered(m) && "Available",
              m.label,
              m.provider !== "group" && m.provider,
            ]
              .filter(Boolean)
              .join(" · "),
            m.id,
          ),
      ),
    );
    if (!models.length) ui.model.add(new Option("No matching models", ""));
    if (models.some((m) => m.id === preferred)) ui.model.value = preferred;
    render();
  }

  async function refresh({
    full = true,
    reset = false,
    message = "",
    error = "",
  } = {}) {
    if (action || !visible()) return;
    read?.abort();
    read = new AbortController();
    const { signal } = read;
    const { origin, threadId } = current.context;
    const previous = reset ? "" : ui.model.value;
    pending = null;
    ui.status.textContent = "Refreshing…";
    ui.error.textContent = "";
    render();
    // A gateway outage must leave the home defaults and restore action usable.
    const [state, list] = await Promise.allSettled([
      ctx.server.call("inspect", { origin, threadId }, { signal }),
      full || !catalog
        ? ctx.server.call("catalog", { origin }, { signal })
        : catalog,
    ]);
    if (signal.aborted) return;
    read = null;
    home = state.value;
    catalog = list.value;
    const catalogError =
      list.reason?.message ||
      (catalog && !catalog.models.length
        ? "No models. Select models in Magpie and refresh."
        : "");
    ui.error.textContent = [error, state.reason?.message, catalogError]
      .filter(Boolean)
      .join(" ");
    ui.status.textContent = message;
    if (reset) ui.search.value = "";
    filter(
      previous || home?.model || home?.currentModel || current.context.model,
    );
  }

  function confirm(method) {
    const restore = method === "restore";
    const model = selected();
    pending = method;
    ui.question.textContent =
      (restore ? "Restore defaults for " : "Set the default for ") +
      home.label +
      "?";
    ui.preview.textContent = restore
      ? "Restore " +
        (home.restore.model || "the Codex default") +
        " via " +
        (home.restore.provider || "the default provider") +
        " and the previous effort in config.toml. The provider entry stays for existing sessions."
      : "Update this home's config.toml to use " +
        model.id +
        " via Magpie. " +
        (home.connected ? "" : "Add or reuse the magpie_deck provider. ") +
        (home.effort && model.effort && !model.efforts.includes(home.effort)
          ? "Use a compatible reasoning effort. "
          : "") +
        "This affects new sessions in Deck and Codex CLI.";
    ui.apply.textContent = restore ? "Restore" : "Apply default";
    render();
    ui.cancel.focus();
  }

  async function run(method) {
    if (!home || action || read || !visible()) return;
    const model = ui.model.value;
    const useDraft = method === "start" && draft();
    const { origin, threadId, mobile } = current.context;
    const version = home.version;
    const call = (name, params) =>
      ctx.server.call(name, { origin, ...params }, { signal });
    action = new AbortController();
    const { signal } = action;
    ui.error.textContent = "";
    ui.status.textContent =
      method === "start" && !useDraft
        ? "Opening a session…"
        : "Applying changes…";
    render();
    let message = "",
      error = "";
    try {
      if (method === "start") {
        if (agent()) {
          const result = await call("useAgentModel", {
            create: true,
            cwd: cwd(),
            model,
          });
          if (signal.aborted) return;
          if (result.warning)
            ctx.notify.toast({ tone: "warning", message: result.warning });
          ctx.navigate.session(result.key, {
            homeId: result.homeId,
            cwd: result.cwd,
          });
        } else {
          const input = await call("prepareSession", { cwd: cwd(), model });
          if (signal.aborted || ctx.context.get().origin !== origin) return;
          if (useDraft) {
            composer.useDraft(input);
            message = "Draft now uses " + model + ".";
          } else if (!(await composer.open(input)))
            throw new Error(
              "Could not open the session. Check the project path and Codex settings.",
            );
        }
        if (mobile && current.context.origin === origin) current.close();
      } else if (method === "use") {
        await call("useAgentModel", {
          threadId,
          model,
          epoch: home.epoch,
          current: home.current,
        });
        message = "Session now uses " + model + ".";
      } else {
        const result = await call(method, { model, version });
        if (result.overridden)
          error =
            "Codex saved the change, but a higher-priority setting overrides it. Check Config diagnostics.";
        else if (method === "restore")
          message = agent()
            ? "Preference cleared."
            : "Previous defaults restored.";
        else
          message = agent()
            ? "Saved for this agent home."
            : "Home default saved.";
      }
    } catch (reason) {
      error =
        reason.message ||
        "Magpie could not complete the change. Refresh and try again.";
    } finally {
      if (!signal.aborted) {
        action = null;
        void refresh({
          full: !!error,
          reset: method === "restore" && !error,
          message,
          error,
        });
      }
    }
  }

  ui.search.oninput = () => filter();
  ui.model.onchange = render;
  ui.cwd.oninput = render;
  ui.refresh.onclick = () => refresh();
  ui.save.onclick = () => (agent() ? run("setDefault") : confirm("setDefault"));
  ui.restore.onclick = () => (agent() ? run("restore") : confirm("restore"));
  ui.apply.onclick = () => run(pending);
  ui.cancel.onclick = () => {
    const button = pending === "restore" ? ui.restore : ui.save;
    pending = null;
    render();
    button.focus();
  };
  ui.use.onclick = () => run("use");
  ui.start.onclick = () => run("start");
  const offComposer = composer.subscribe(render);
  const offPush = ctx.events.onPush("changed", ({ origin }) => {
    if (current.context.origin === origin)
      void refresh({ full: false, reset: true });
  });
  const offResync = ctx.events.onResync(() => refresh());
  // The agent's native toolbar or another tab can change the live model.
  // Wait for a pause in streaming without disabling search or the picker.
  let changedTimer, agentRead;
  const offAgent = ctx.events.on(
    "codex-deck.agents/session-changed",
    (event) => {
      const { origin, threadId } = current.context;
      if (!agent() || !visible() || threadId !== event.key) return;
      clearTimeout(changedTimer);
      changedTimer = setTimeout(async () => {
        if (read || action || !home) return;
        const previous = home;
        agentRead?.abort();
        agentRead = new AbortController();
        const { signal } = agentRead;
        const state = await ctx.server
          .call("inspect", { origin, threadId }, { signal })
          .catch(() => null);
        if (signal.aborted || !state || read || action || previous !== home)
          return;
        home = state;
        filter();
      }, 350);
    },
  );
  const offTurn = ctx.events.on("bridge/turn-ended", ({ session, home }) => {
    if (
      agent() &&
      current.context.origin === home &&
      current.context.threadId === session
    )
      void refresh({ full: false });
  });
  const stop = () => {
    clearTimeout(changedTimer);
    agentRead?.abort();
    read?.abort();
    action?.abort();
    read = action = pending = null;
  };
  void refresh();
  return {
    update(next) {
      const before = current.context,
        wasVisible = visible();
      current = next;
      const changed = before.origin !== next.context.origin;
      if (changed) {
        home = catalog = null;
        ui.search.value = ui.cwd.value = "";
        ui.model.replaceChildren();
      }
      if (
        changed ||
        wasVisible !== visible() ||
        before.threadId !== next.context.threadId ||
        before.cwd !== next.context.cwd
      ) {
        stop();
        void refresh({ full: changed || !wasVisible, reset: changed });
      } else if (agent() && next.context.model !== before.model) {
        void refresh({ full: false });
      }
    },
    dispose() {
      stop();
      offComposer();
      offAgent();
      offPush();
      offResync();
      offTurn();
      el.replaceChildren();
    },
  };
}

export default {
  apply(ctx) {
    const composer = connectComposer(ctx);
    ctx.panes.register("right", {
      id: "magpie",
      title: "Magpie",
      icon: "sparkles",
      isolation: "shadow",
      description: "Browse Magpie models",
      requiresSession: false,
      component: { mount: (el, props) => mount(ctx, el, props, composer) },
    });
    ctx.commands.register({
      id: "magpie",
      title: "Magpie",
      description: "Open the Magpie model picker",
      requiresSession: false,
      run: () => {
        ctx.navigate.pane("right", "magpie");
      },
    });
  },
};
