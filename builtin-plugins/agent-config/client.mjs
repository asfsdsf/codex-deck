import { createPluginApi } from "../../web/deck-plugins-api";
import { createPollingSubscription } from "../../web/transport/shared";

const styles = `
<style>
  * { box-sizing:border-box; min-width:0; }
  .config { color:var(--deck-fg); font:calc(13px * var(--deck-font-scale,1))/1.5 var(--deck-font-sans,system-ui); container-type:inline-size; overflow-wrap:anywhere; }
  .stack { display:grid; gap:14px; }
  header, .actions { display:flex; gap:8px; align-items:center; justify-content:space-between; flex-wrap:wrap; }
  .actions { justify-content:flex-end; }
  .panel { border:1px solid var(--deck-border); background:var(--deck-surface); padding:14px; border-radius:12px; }
  .draft { margin-top:4px; display:grid; gap:8px; }
  dialog { width:min(36rem,calc(100% - 24px)); max-height:90dvh; margin:auto; overflow:auto; overscroll-behavior:contain; color:var(--deck-fg); background:var(--deck-bg); border:1px solid var(--deck-border); border-radius:12px; padding:16px; }
  dialog::backdrop { background:rgb(0 0 0 / .5); }
  dialog > header { margin-bottom:14px; }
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
  <header><p class="hint" id="source" role="status">Reading defaults…</p><div class="actions"><button class="link" id="edit">Edit defaults</button><button class="link" hidden id="reset">Reset</button></div></header>
  <header class="subtle" id="different" hidden><p class="hint">The last new session started with different settings.</p><button class="link" id="apply">Use shown defaults</button></header>
  <p id="draftProblem" role="alert"></p>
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

function elements(el, html, includeStyles = true) {
  el.innerHTML = (includeStyles ? styles : "") + html;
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

// The page registry can belong to a secondary Codex home. Agent services
// and their change events always live on the destination's main runtime.
function configServer(ctx, homeId) {
  if (ctx.context.get().homeId === homeId) return ctx.server;
  const api = createPluginApi(homeId);
  const pluginId = ctx.plugin.id;
  return {
    call: (method, params, { signal }) =>
      api.callService(pluginId, method, params, { pluginId, signal }),
    watch(origin, refresh) {
      // The page's live stream only carries events for the page's home.
      const controller = new AbortController();
      const { signal } = controller;
      let cursor;
      const stop = createPollingSubscription(async () => {
        let batch;
        try {
          batch = await api.events(cursor, 20_000, signal);
        } catch {
          // Resume from the last cursor after a temporary disconnect.
          return;
        }
        if (signal.aborted) return;
        const resync = !cursor || batch.reset;
        cursor = batch.cursor;
        if (
          resync ||
          batch.events.some(
            ({ name, payload }) =>
              name === "codex-deck.agents/settings-changed" ||
              (name === "ui/push" &&
                payload?.pluginId === pluginId &&
                payload.topic === "changed" &&
                payload.payload?.origin === origin()),
          )
        )
          refresh();
      }, 1000);
      return () => {
        stop();
        controller.abort();
      };
    },
  };
}

function subscribe(ctx, server, origin, refresh) {
  if (server.watch) return server.watch(origin, refresh);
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

// Keep only drafts with explicit overrides. The preview contains the picker
// options, never the file contents loaded by the defaults editor.
const assistantChoices = new WeakMap();

function mountDraft(ctx, el, props) {
  const ui = elements(el, draft);
  const origin = "agent:" + props.agentId;
  const server = configServer(ctx, props.context.homeId);
  const key = props.assistantDraft;
  const saved = assistantChoices.get(key);
  let editor, read;
  let info = saved?.info.origin === origin ? saved.info : null;
  let selection = info ? saved.selection : {};
  const chosen = () => Object.keys(selection).length > 0;
  function draw() {
    if (!info) return;
    if (key && chosen()) assistantChoices.set(key, { info, selection });
    const model = selection.model ?? info.model;
    const row = info.models.find((item) => item.id === model);
    props.setControls({
      model,
      effort:
        selection.effort ??
        (selection.model ? (row?.defaultEffort ?? null) : info.effort),
      models: info.models,
      efforts: row?.efforts ?? info.efforts,
      // A custom command may list choices only after session/new. Keep
      // manual entry available without carrying over the old model's effort.
      allowCustomEffort:
        info.effort !== null ||
        Object.hasOwn(info.fields ?? {}, "effort") ||
        (info.type === "custom" && !info.fields),
      selection,
      onChange: choose,
    });
    ui.reset.hidden = !chosen();
    ui.different.hidden = chosen() || !info.differsFromLast;
    ui.reset.disabled = ui.apply.disabled = ui.edit.disabled = props.busy;
    ui.source.textContent = chosen()
      ? "Applies to this session only."
      : source(info);
    ui.source.title = info.path ?? "";
    ui.draftProblem.textContent = info.issue ?? "";
  }
  function choose(next) {
    selection = next;
    if (key && !chosen()) assistantChoices.delete(key);
    props.setSelection(chosen() ? selection : null);
    draw();
  }
  async function refresh() {
    read?.abort();
    if (!props.context.visible || props.context.origin !== origin || props.busy)
      return;
    const { signal } = (read = new AbortController());
    try {
      const result = await server.call(
        "inspect",
        { origin, draft: true },
        { signal },
      );
      if (signal.aborted || result.origin !== origin) return;
      const changed =
        info && (info.path !== result.path || info.type !== result.type);
      info = result;
      if (changed) reset();
      else draw();
    } catch (error) {
      if (signal.aborted) return;
      info = null;
      reset();
      props.setControls(null);
      ui.different.hidden = ui.reset.hidden = true;
      ui.source.textContent = "The agent will choose its defaults.";
      ui.draftProblem.textContent = error.message;
    }
  }
  ui.edit.onclick = () => {
    if (!key) return ctx.navigate.settings("codex-deck.agent-config");
    // The settings page belongs to the workspace behind the assistant.
    // Keep the existing editor pinned to the selected destination instead.
    editor = openDraftEditor(ctx, el, props, server, () => {
      editor = null;
      void refresh();
    });
  };
  ui.apply.onclick = () =>
    choose({
      ...(info.model && info.modelSource !== "acp" && { model: info.model }),
      ...(info.effort !== null &&
        info.effortSource !== "acp" && { effort: info.effort }),
    });
  function reset() {
    choose({});
  }
  ui.reset.onclick = reset;
  let unsubscribe;
  function watch() {
    unsubscribe?.();
    if (props.context.visible) {
      unsubscribe = subscribe(
        ctx,
        server,
        () => origin,
        () => {
          editor?.onChange();
          void refresh();
        },
      );
    }
    void refresh();
  }
  // Sending is possible as soon as the destination is active. Restore the
  // selection synchronously, before checking for updated home defaults.
  if (info) choose(selection);
  watch();
  return {
    update(next) {
      const wake =
        next.context.visible !== props.context.visible ||
        next.context.origin !== props.context.origin;
      const wasBusy = props.busy;
      props = next;
      editor?.update(next);
      if (wasBusy !== props.busy) draw();
      if (wake) watch();
      else if (wasBusy && !props.busy) void refresh();
    },
    dispose() {
      read?.abort();
      editor?.dispose();
      unsubscribe?.();
      props.setSelection(null);
      props.setControls(null);
      el.replaceChildren();
    },
  };
}

function openDraftEditor(ctx, el, props, server, onClose) {
  const dialog = document.createElement("dialog");
  dialog.setAttribute("aria-label", "Agent config");
  dialog.innerHTML = `<header><strong>Agent config</strong><button type="button">Close</button></header><div></div>`;
  el.append(dialog);
  const editor = mountEditor(ctx, dialog.lastElementChild, props, server);
  function dispose() {
    editor.dispose();
    dialog.close();
    dialog.remove();
  }
  function close() {
    if (editor.dirty && !window.confirm("Discard changes to the agent config?"))
      return;
    props.setDirty(false);
    dispose();
    onClose();
  }
  dialog.querySelector("button").onclick = close;
  dialog.onkeydown = (event) => event.stopPropagation();
  dialog.oncancel = (event) => {
    event.preventDefault();
    close();
  };
  dialog.showModal();
  return { update: editor.update, onChange: editor.onChange, dispose };
}

function mountEditor(ctx, el, props, server = ctx.server) {
  const ui = elements(el, editor, !props.assistantDraft);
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
      const result = await server.call(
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
  // In the assistant the draft already watches this origin for both pieces.
  const unsubscribe = props.assistantDraft
    ? null
    : subscribe(ctx, server, current, onChange);
  void refresh();
  return {
    get dirty() {
      return dirty;
    },
    onChange,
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
      unsubscribe?.();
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
