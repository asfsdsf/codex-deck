const styles = `
<style>
  * { box-sizing:border-box; min-width:0; }
  .config { color:var(--deck-fg); font:calc(13px * var(--deck-font-scale,1))/1.5 var(--deck-font-sans,system-ui); container-type:inline-size; overflow-wrap:anywhere; }
  .stack { display:grid; gap:14px; }
  header, .actions { display:flex; gap:8px; align-items:center; justify-content:space-between; flex-wrap:wrap; }
  .actions { justify-content:flex-end; }
  .panel { border:1px solid var(--deck-border); background:var(--deck-surface); padding:14px; border-radius:12px; }
  .draft { margin-top:4px; display:grid; gap:8px; }
  .pair { display:grid; grid-template-columns:minmax(0,1.6fr) minmax(0,1fr); gap:10px; }
  h3, p { margin:0; font:inherit; }
  h3, strong, label { font-weight:550; }
  code, textarea { font: .96em/1.55 var(--deck-font-mono,monospace); }
  .hint, .draft h3, .draft label, code { color:var(--deck-fg-muted); font-size:.94em; }
  input, button, select, textarea { max-width:100%; display:block; border:1px solid var(--deck-border); color:var(--deck-fg); background:var(--deck-bg); font:inherit; border-radius:8px; padding:7px 10px; }
  input, select, textarea { width:100%; margin-top:5px; font-weight:400; font-size:13px; text-overflow:ellipsis; }
  textarea { font:12px/1.55 var(--deck-font-mono,monospace); tab-size:2; white-space:pre; overflow:auto; resize:vertical; min-height:12rem; height:38dvh; }
  button { cursor:pointer; font-weight:550; }
  button:not(:disabled):hover { border-color:var(--deck-accent); }
  button.link { background:none; padding:2px; color:var(--deck-accent); border-color:transparent; font-size:.95em; }
  button.link:not(:disabled):hover { text-decoration:underline; }
  :disabled { cursor:default; opacity:.58; }
  :focus-visible { outline:2px solid var(--deck-accent); outline-offset:2px; }
  .primary { background:var(--deck-accent); color:var(--deck-accent-fg); border-color:transparent; }
  .primary:not(:disabled):hover { filter:brightness(.93); }
  .subtle { background:var(--deck-surface-subtle); border-radius:8px; padding:10px 12px; }
  .warning { border:1px solid var(--deck-accent); }
  #changes { white-space:pre-line; }
  #manual:not([hidden]) { display:grid; gap:8px; }
  .badge { border-radius:5px; background:var(--deck-surface-subtle); padding:3px 7px; font-size:.9em; }
  [role=alert] { color:var(--deck-danger); }
  [hidden], p:empty, .actions:empty { display:none; }
  @container (max-width:340px) { .pair { grid-template-columns:1fr; } .panel { padding:10px; } }
  @media (pointer:coarse) { input, select, textarea { font-size:16px; } button, input, select { min-height:42px; } }
</style>`;

const draft = `
<section class="config draft" aria-label="Agent defaults">
  <header><h3>For this session</h3><button class="link" id="edit">Edit defaults</button></header>
  <div class="pair" id="pickers" hidden>
    <label>Model<select id="model"></select></label>
    <label>Reasoning effort<select id="effort"></select></label>
  </div>
  <div id="manual" hidden>
    <div class="pair">
      <label>ACP model ID<input id="modelId" maxlength="1024" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <label>Effort ID<input id="effortId" maxlength="128" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
    </div>
    <p class="hint">Leave blank to use the agent’s choice. Deck checks these IDs before sending your message.</p>
  </div>
  <header><p class="hint" id="source" role="status">Reading defaults…</p><div class="actions"><button class="link" hidden id="enter">Enter IDs</button><button class="link" hidden id="reset">Reset</button></div></header>
  <header class="subtle" id="different" hidden><p class="hint">The last new session started with different settings.</p><button class="link" id="apply">Use shown defaults</button></header>
  <p id="problem" role="alert"></p>
</section>`;

const editor = `
<section class="config stack" aria-label="Agent configuration">
  <header><h3 id="label">Reading agent settings…</h3><button id="reload">Reload</button></header>
  <div class="subtle" id="target" hidden><code id="file"></code><p class="hint" id="scope"></p></div>
  <p id="pins" class="hint"></p>
  <p id="problem" role="alert"></p>
  <p id="status" role="status"></p>
  <div id="form" class="panel stack" hidden>
    <header><strong>New session defaults</strong><span class="badge" id="format"></span></header>
    <label id="providerField">Provider ID<input id="provider" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
    <div class="pair">
      <label>Model ID<input id="model" list="models" placeholder="Agent default" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <label id="effortField">Reasoning effort<input id="effort" list="efforts" placeholder="Agent default" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
    </div>
    <datalist id="models"></datalist><datalist id="efforts"></datalist>
    <p class="hint" id="inherited"></p>
    <p class="hint">Use the IDs your agent accepts. Saving changes the file for future sessions, including sessions outside Deck. Some agents read it only at startup.</p>
  </div>
  <div id="advanced" class="stack" hidden>
    <header><strong>Configuration file</strong><button id="reveal">Edit file</button><button id="back" hidden>Back to defaults</button></header>
    <p class="hint" id="privacy">Opening the file displays its full contents, including any keys or tokens, in this browser.</p>
    <label id="rawField" hidden>File contents<textarea id="content" autocomplete="off" autocapitalize="off" spellcheck="false" wrap="off"></textarea></label>
  </div>
  <div class="actions" id="buttons" hidden><button id="discard">Discard</button><button class="primary" id="review">Review changes</button></div>
  <div class="panel stack warning" id="confirm" hidden>
    <strong id="question"></strong><p id="changes"></p><code id="destination"></code>
    <div class="actions"><button id="cancel">Cancel</button><button class="primary" id="save">Save changes</button></div>
  </div>
</section>`;

function elements(el, html) {
  el.innerHTML = styles + html;
  return Object.fromEntries(
    [...el.querySelectorAll("[id]")].map((node) => [node.id, node]),
  );
}

function source(info) {
  if (!info.modelSource && !info.effortSource)
    return "Defaults will be chosen by the agent.";
  const labels = new Set(
    [info.modelSource, info.effortSource]
      .filter(Boolean)
      .map((item) =>
        item === "acp"
          ? "Last new session"
          : item === "file"
            ? "Home config"
            : item,
      ),
  );
  return [...labels].join(" · ");
}

function subscribe(ctx, origin, refresh) {
  const offPush = ctx.events.onPush("changed", (event) => {
    if (event.origin === origin()) refresh();
  });
  const offSettings = ctx.events.on(
    "codex-deck.agents/settings-changed",
    refresh,
  );
  const offResync = ctx.events.onResync(refresh);
  return () => {
    offPush();
    offSettings();
    offResync();
  };
}

function mountDraft(ctx, el, props) {
  const ui = elements(el, draft);
  const origin = "agent:" + props.agentId;
  let read,
    info,
    selection = {},
    manual = false;
  const chosen = () => Object.keys(selection).length > 0;
  function updateEffort() {
    const id = selection.model ?? info.model;
    const row = info.models.find((model) => model.id === id);
    const fallback = selection.model ? row?.defaultEffort : info.effort;
    const options = row?.efforts ?? info.efforts;
    ui.effort.replaceChildren(new Option(fallback || "Auto", ""));
    for (const value of options) {
      if (value !== fallback || selection.model || selection.effort === value)
        ui.effort.add(new Option(value || "Provider default", "pick:" + value));
    }
    if (selection.effort !== undefined) {
      if (!options.includes(selection.effort))
        ui.effort.add(
          new Option(
            selection.effort || "Provider default",
            "pick:" + selection.effort,
          ),
        );
      ui.effort.value = "pick:" + selection.effort;
    }
    ui.effort.disabled = props.busy || !ui.effort.options[1];
  }
  function draw() {
    if (!info) return;
    const current = info.models.find((row) => row.id === info.model);
    ui.model.replaceChildren(
      new Option(current?.name ?? info.model ?? "Agent default", ""),
    );
    for (const row of info.models) {
      if (row.id !== info.model || selection.model === row.id)
        ui.model.add(new Option(row.name, row.id));
    }
    if (
      selection.model &&
      !info.models.some((row) => row.id === selection.model)
    )
      ui.model.add(new Option(selection.model, selection.model));
    ui.model.value = selection.model ?? "";
    ui.model.title = selection.model ?? info.model ?? "Agent default";
    ui.model.disabled = props.busy || !ui.model.options[1];
    updateEffort();
    ui.pickers.hidden = manual;
    ui.manual.hidden = !manual;
    ui.modelId.placeholder = info.model || "Agent default";
    ui.effortId.placeholder = selection.model ? "Auto" : info.effort || "Auto";
    ui.enter.hidden = false;
    ui.enter.textContent = manual ? "Show choices" : "Enter IDs";
    ui.reset.hidden = !chosen() && !manual;
    ui.different.hidden = manual || chosen() || !info.differsFromLast;
    ui.reset.disabled =
      ui.apply.disabled =
      ui.enter.disabled =
      ui.edit.disabled =
      ui.modelId.disabled =
      ui.effortId.disabled =
        props.busy;
    ui.source.textContent = chosen()
      ? "Applies to this session only."
      : source(info);
    ui.source.title = info.path ?? "";
    ui.problem.textContent = info.issue ?? "";
  }
  function choose(next) {
    selection = next;
    props.setSelection(chosen() ? selection : null);
    draw();
  }
  async function refresh() {
    read?.abort();
    if (!props.context.visible || props.context.origin !== origin || props.busy)
      return;
    const { signal } = (read = new AbortController());
    try {
      const result = await ctx.server.call(
        "inspect",
        { origin, draft: true },
        { signal },
      );
      if (signal.aborted || result.origin !== origin) return;
      if (info && (info.path !== result.path || info.type !== result.type))
        reset();
      info = result;
      draw();
    } catch (error) {
      if (signal.aborted) return;
      info = null;
      reset();
      ui.pickers.hidden =
        ui.different.hidden =
        ui.manual.hidden =
        ui.enter.hidden =
        ui.reset.hidden =
          true;
      ui.source.textContent = "The agent will choose its defaults.";
      ui.problem.textContent = error.message;
    }
  }
  ui.edit.onclick = () => ctx.navigate.settings("codex-deck.agent-config");
  ui.apply.onclick = () =>
    choose({
      ...(info.model && info.modelSource !== "acp" && { model: info.model }),
      ...(info.effort !== null &&
        info.effortSource !== "acp" && { effort: info.effort }),
    });
  ui.model.onchange = () =>
    choose(ui.model.value ? { model: ui.model.value } : {});
  ui.effort.onchange = () => {
    const next = { ...selection };
    if (ui.effort.value) next.effort = ui.effort.value.slice(5);
    else delete next.effort;
    choose(next);
  };
  function reset() {
    manual = false;
    ui.modelId.value = ui.effortId.value = "";
    choose({});
  }
  ui.reset.onclick = reset;
  ui.enter.onclick = () => {
    manual = !manual;
    if (manual) {
      ui.modelId.value = selection.model ?? "";
      ui.effortId.value = selection.effort ?? "";
    }
    draw();
    if (manual) ui.modelId.focus();
  };
  ui.modelId.oninput = ui.effortId.oninput = () => {
    const model = ui.modelId.value.trim();
    const effort = ui.effortId.value.trim();
    choose({ ...(model && { model }), ...(effort && { effort }) });
  };
  const unsubscribe = subscribe(ctx, () => origin, refresh);
  void refresh();
  return {
    update(next) {
      const wake =
        next.context.visible !== props.context.visible ||
        next.context.origin !== props.context.origin;
      const wasBusy = props.busy;
      props = next;
      if (wasBusy !== props.busy) draw();
      if (wake || (wasBusy && !props.busy)) void refresh();
    },
    dispose() {
      read?.abort();
      unsubscribe();
      props.setSelection(null);
      el.replaceChildren();
    },
  };
}

function mountEditor(ctx, el, props) {
  const ui = elements(el, editor);
  let info,
    request,
    baseline,
    dirty = false,
    raw = null,
    pending;
  const current = () => props.context.origin;
  const locked = (key) =>
    !!info[key + "Source"] && !["file", "acp"].includes(info[key + "Source"]);
  const inFile = () => raw !== null;
  const rows = ["model", "effort", "provider"];
  const changes = () =>
    Object.fromEntries(
      rows
        .filter(
          (key) =>
            Object.hasOwn(baseline, key) &&
            (ui[key].value.trim() || null) !== baseline[key],
        )
        .map((key) => [key, ui[key].value.trim() || null]),
    );
  function edited() {
    pending = null;
    ui.confirm.hidden = true;
    dirty = inFile()
      ? ui.content.value !== raw.replace(/\r\n?/g, "\n")
      : Object.keys(changes()).length > 0;
    ui.buttons.hidden = !dirty;
    ui.reveal.disabled = ui.back.disabled = dirty;
    props.setDirty(dirty);
    ui.status.textContent = "";
    ui.problem.textContent = inFile() ? "" : (info.issue ?? "");
  }
  function busy(on) {
    for (const item of el.querySelectorAll("input, button, textarea"))
      item.disabled = on;
    if (!on && info) {
      for (const key of ["model", "effort"]) ui[key].disabled = locked(key);
      ui.reveal.disabled = ui.back.disabled = dirty;
    }
  }
  function mode(content) {
    raw = content;
    ui.content.value = content ?? "";
    ui.form.hidden = inFile() || !info.fields;
    ui.reveal.hidden = ui.privacy.hidden = inFile();
    ui.rawField.hidden = ui.back.hidden = !inFile();
    edited();
  }
  function fill(result) {
    info = result;
    baseline = { ...info.fields };
    let effortEdited = false;
    ui.label.textContent = info.label + " · " + info.name;
    ui.target.hidden = ui.advanced.hidden = !info.path;
    ui.file.textContent = info.path ?? "";
    ui.scope.textContent = [
      info.exists ? "" : "Saving creates this file.",
      info.shared
        ? "This DeepSeek home patch applies to all profiles in this home."
        : "",
    ]
      .filter(Boolean)
      .join(" ");
    ui.pins.textContent = ["model", "effort"]
      .filter(locked)
      .map(
        (key) =>
          info[key + "Source"] +
          " sets the " +
          key +
          " to “" +
          info[key] +
          "”. Change it in the agent environment.",
      )
      .join(" ");
    ui.format.textContent = info.format?.toUpperCase() ?? "";
    for (const key of rows) ui[key].value = info.fields?.[key] ?? "";
    ui.effortField.hidden = !Object.hasOwn(info.fields ?? {}, "effort");
    ui.providerField.hidden = !Object.hasOwn(info.fields ?? {}, "provider");
    function suggestions(changed) {
      const models = info.models
        .map((row) => {
          if (info.type === "dsh" && row.id.startsWith("[")) {
            try {
              const [provider, id] = JSON.parse(row.id);
              return { ...row, provider, id };
            } catch {
              return null;
            }
          }
          return row;
        })
        .filter(Boolean);
      ui.models.replaceChildren(
        ...models
          .filter((row) => !row.provider || row.provider === ui.provider.value)
          .map((row) => new Option(row.name, row.id)),
      );
      const row = models.find(
        (item) =>
          item.id === ui.model.value.trim() &&
          (!item.provider || item.provider === ui.provider.value),
      );
      // A per-model edit is relative to the new model's own saved value.
      // Never carry the previous model's default over as an explicit edit.
      if (changed === ui.model && info.effortPerModel && !locked("effort")) {
        baseline.effort =
          ui.model.value.trim() === info.fields.model
            ? info.fields.effort
            : (row?.defaultEffort ?? null);
        if (!effortEdited) ui.effort.value = baseline.effort ?? "";
      }
      ui.inherited.textContent = "";
      if (
        info.inheritsModelEffort &&
        !locked("effort") &&
        !ui.effort.value.trim() &&
        row?.defaultEffort
      )
        ui.inherited.textContent =
          "Leaving effort blank uses the model default (“" +
          row.defaultEffort +
          "”).";
      ui.efforts.replaceChildren(
        ...(row?.efforts ?? info.efforts)
          .filter(Boolean)
          .map((effort) => new Option(effort, effort)),
      );
    }
    ui.model.oninput =
      ui.provider.oninput =
      ui.effort.oninput =
        (event) => {
          if (event.target === ui.effort)
            effortEdited = (ui.effort.value.trim() || null) !== baseline.effort;
          suggestions(event.target);
          edited();
        };
    suggestions();
    mode(null);
    if (!info.path)
      ui.status.textContent =
        "This agent has no native config mapping. The draft can use the last new session’s options while the agent is running.";
  }
  async function call(method, params, accept) {
    request?.abort();
    const origin = current();
    const { signal } = (request = new AbortController());
    busy(true);
    ui.problem.textContent = "";
    try {
      const result = await ctx.server.call(
        method,
        { origin, ...params },
        { signal },
      );
      if (!signal.aborted && origin === current()) accept(result);
    } catch (error) {
      if (signal.aborted) return;
      ui.problem.textContent = error.message;
      ui.confirm.hidden = true;
      ui.buttons.hidden = !dirty;
      if (!info) ui.label.textContent = "Could not load this agent home";
    } finally {
      if (!signal.aborted) {
        request = null;
        busy(false);
      }
    }
  }
  const refresh = () => call("inspect", {}, fill);
  ui.reload.onclick = () => {
    if (
      !dirty ||
      window.confirm("Discard changes and reload this agent config?")
    )
      void refresh();
  };
  ui.content.oninput = edited;
  ui.discard.onclick = () => fill(info);
  ui.reveal.onclick = () =>
    call("readFile", { version: info.version }, ({ content }) => mode(content));
  ui.back.onclick = () => mode(null);
  ui.review.onclick = () => {
    pending = { version: info.version };
    ui.question.textContent =
      (info.exists ? "Update " : "Create ") + info.label + "’s config?";
    if (inFile()) {
      const text = ui.content.value;
      pending.content = raw.includes("\r\n")
        ? text.replace(/\n/g, "\r\n")
        : text;
      ui.changes.textContent = "Replace the file with the edited contents.";
    } else {
      pending.changes = changes();
      ui.changes.textContent = Object.entries(pending.changes)
        .map(
          ([key, value]) =>
            key +
            " · " +
            (baseline[key] ?? "Agent default") +
            " → " +
            (value ?? "Agent default"),
        )
        .join("\n");
    }
    ui.problem.textContent = "";
    ui.confirm.hidden = false;
    ui.buttons.hidden = true;
    ui.destination.textContent = info.path;
    ui.confirm.scrollIntoView({ block: "nearest" });
    ui.cancel.focus({ preventScroll: true });
  };
  ui.cancel.onclick = edited;
  ui.save.onclick = () => {
    if (!pending || info.origin !== current() || request) return;
    void call("save", pending, (result) => {
      fill(result);
      ui.status.textContent =
        "Saved. Open sessions keep their current settings.";
    });
  };
  function onChange() {
    if (request) return;
    if (dirty || inFile())
      ui.status.textContent =
        "Check for changes by reloading before saving. Reloading discards edits.";
    else if (props.context.visible) void refresh();
  }
  const unsubscribe = subscribe(ctx, current, onChange);
  void refresh();
  return {
    update(next) {
      const changed = current() !== next.context.origin;
      const wake = !props.context.visible && next.context.visible;
      props = next;
      if (changed) {
        info = pending = raw = null;
        props.setDirty((dirty = false));
        ui.form.hidden =
          ui.target.hidden =
          ui.confirm.hidden =
          ui.advanced.hidden =
          ui.buttons.hidden =
            true;
        ui.content.value =
          ui.label.textContent =
          ui.pins.textContent =
          ui.status.textContent =
            "";
        void refresh();
      } else if (wake && !request && !dirty && !inFile()) void refresh();
    },
    dispose() {
      request?.abort();
      unsubscribe();
      el.replaceChildren();
    },
  };
}

export default {
  apply(ctx) {
    ctx.slots.register("agent.draft", {
      id: "defaults",
      isolation: "shadow",
      component: { mount: (el, props) => mountDraft(ctx, el, props) },
    });
    ctx.settings.register({
      scope: "agent",
      title: "Agent config",
      icon: "settings",
      isolation: "shadow",
      component: { mount: (el, props) => mountEditor(ctx, el, props) },
    });
    ctx.commands.register({
      id: "agent-config",
      title: "Agent config",
      description:
        "Edit this agent home’s configuration and new session defaults",
      requiresSession: false,
      run: () => ctx.navigate.settings("codex-deck.agent-config"),
    });
  },
};
