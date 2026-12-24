/**
 * Turn notes, client half. A self-contained module (no imports) that runs in
 * the Codex Deck page. It registers the session toggle, the status tip, a
 * right-pane entry, a settings page and the /turn-notes command. Its views
 * are plain DOM mountables in shadow roots, styled only with the `--deck-*`
 * tokens, so they follow the light and dark themes.
 */
const PANE_ID = "notes";

const CSS = `
.tn {
  display: grid;
  gap: 12px;
  padding: 12px;
  font: 13px/1.5 var(--deck-font-sans, system-ui, sans-serif);
  color: var(--deck-fg);
}
.tn p { margin: 0; }
.tn-muted { color: var(--deck-fg-muted); }
.tn-error { color: var(--deck-danger); }
.tn-list { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
.tn-note {
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--deck-border);
  border-radius: var(--deck-radius);
  background: var(--deck-surface-subtle);
  overflow-wrap: anywhere;
}
.tn-note[data-status="failed"] {
  border-color: color-mix(in srgb, var(--deck-danger) 50%, var(--deck-border));
}
.tn-meta { font-size: 12px; color: var(--deck-fg-muted); }
.tn-text { white-space: pre-wrap; }
.tn-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.tn button, .tn input, .tn select {
  min-height: 36px;
  border: 1px solid var(--deck-border);
  border-radius: var(--deck-radius);
  color: var(--deck-fg);
  font: inherit;
}
.tn button {
  justify-self: start;
  padding: 6px 12px;
  background: var(--deck-surface);
  cursor: pointer;
}
.tn button:hover { background: var(--deck-surface-subtle); }
.tn button.tn-primary {
  border-color: transparent;
  background: var(--deck-accent);
  color: var(--deck-accent-fg);
}
.tn input { width: 6rem; padding: 6px 8px; background: var(--deck-bg); }
.tn select { max-width: 100%; background: var(--deck-bg); padding: 0 8px; }
.tn :focus-visible { outline: 2px solid var(--deck-accent); outline-offset: 1px; }
`;

const errorText = (error) =>
  error instanceof Error ? error.message : String(error);

/** Put the stylesheet and a root element into the (shadow) mount element. */
function frame(el) {
  const style = document.createElement("style");
  style.textContent = CSS;
  const root = document.createElement("div");
  root.className = "tn";
  el.replaceChildren(style, root);
  return root;
}

function line(text, className = "tn-muted", role = "status") {
  const p = document.createElement("p");
  p.className = className;
  p.setAttribute("role", role);
  p.textContent = text;
  return p;
}

/** The right pane: this session's notes, refreshed when the server pushes. */
function mountPane(ctx, el, props) {
  const root = frame(el);
  let threadId = props.context.threadId;
  let controller = null;

  const view = (notes) => {
    if (!notes.length)
      return [
        line(
          ctx.session.isOn(threadId)
            ? "No turn has ended since notes were turned on."
            : "Turn on Turn notes from this session's menu to take notes.",
        ),
      ];
    const list = document.createElement("ol");
    list.className = "tn-list";
    for (const note of [...notes].reverse()) {
      const item = document.createElement("li");
      item.className = "tn-note";
      item.dataset.status = note.status;
      const meta = document.createElement("div");
      meta.className = "tn-meta";
      meta.textContent = `${note.status} · ${new Date(note.at).toLocaleTimeString()}`;
      const text = document.createElement("div");
      text.className = "tn-text";
      // textContent, never innerHTML: notes contain model output.
      text.textContent = note.text || "(no text)";
      item.append(meta, text);
      list.append(item);
    }
    const clear = document.createElement("button");
    clear.type = "button";
    clear.textContent = "Clear notes";
    clear.addEventListener("click", () => {
      ctx.server
        .call("clear", { threadId })
        .catch((error) =>
          ctx.notify.toast({ tone: "error", message: errorText(error) }),
        );
    });
    return [list, clear];
  };

  const render = async () => {
    controller?.abort();
    const current = (controller = new AbortController());
    if (!threadId) {
      root.replaceChildren(line("Select a session to see its notes."));
      return;
    }
    try {
      const notes = await ctx.server.call(
        "list",
        { threadId },
        { signal: current.signal },
      );
      if (!current.signal.aborted) root.replaceChildren(...view(notes));
    } catch (error) {
      if (!current.signal.aborted)
        root.replaceChildren(
          line(
            `Could not load notes: ${errorText(error)}`,
            "tn-error",
            "alert",
          ),
        );
    }
  };

  const offPush = ctx.events.onPush("notes", (payload) => {
    if (payload?.threadId === threadId) void render();
  });
  // Events were missed (daemon restart, long sleep): read the notes again.
  const offResync = ctx.events.onResync(() => void render());
  void render();

  return {
    update(next) {
      if (next.context.threadId === threadId) return;
      threadId = next.context.threadId;
      void render();
    },
    dispose() {
      controller?.abort();
      offPush();
      offResync();
      el.replaceChildren();
    },
  };
}

/** The note limit and an explicit opt-in to automatic summaries. */
function mountSettings(ctx, el, props) {
  const root = frame(el);
  let latest = props;
  let saved = null;

  const field = document.createElement("label");
  field.className = "tn-row";
  field.append("Notes kept per session");
  const input = document.createElement("input");
  input.type = "number";
  input.min = "1";
  input.max = "200";
  input.step = "1";
  input.inputMode = "numeric";
  input.disabled = true;
  field.append(input);
  const summaries = document.createElement("label");
  summaries.className = "tn-row";
  const home = document.createElement("select");
  home.disabled = true;
  home.add(new Option("Off", ""));
  summaries.append("Automatic summaries", home);
  const save = document.createElement("button");
  save.type = "button";
  save.disabled = true;
  save.className = "tn-primary";
  save.textContent = "Save";
  const status = line("Loading…");
  root.append(
    field,
    summaries,
    line(
      "When enabled, Turn notes sends up to 4,000 characters of each completed reply in opted-in sessions to this destination. Summaries have their own session history.",
    ),
    save,
    status,
  );

  // Unsaved edits make Codex Deck ask before the page is left.
  const dirty = () =>
    saved !== null &&
    (input.value !== String(saved.limit) ||
      home.value !== (saved.summaryHomeId ?? ""));
  input.addEventListener("input", () => latest.setDirty(dirty()));
  home.addEventListener("change", () => latest.setDirty(dirty()));
  const display = (settings) => {
    saved = settings;
    input.value = String(settings.limit);
    if (
      settings.summaryHomeId &&
      !Array.from(home.options).some(
        (item) => item.value === settings.summaryHomeId,
      )
    )
      home.add(new Option("Unavailable destination", settings.summaryHomeId));
    home.value = settings.summaryHomeId ?? "";
    input.disabled = home.disabled = save.disabled = false;
  };
  const stop = ctx.events.onPush("settings", (settings) => {
    if (saved && !dirty()) display(settings);
  });
  save.addEventListener("click", async () => {
    save.disabled = true;
    try {
      display(
        await ctx.server.call("saveSettings", {
          limit: Number(input.value),
          summaryHomeId: home.value || null,
        }),
      );
      latest.setDirty(false);
      status.textContent = "Saved.";
    } catch (error) {
      status.textContent = errorText(error);
    } finally {
      save.disabled = false;
    }
  });
  Promise.all([
    ctx.server.call("getSettings"),
    ctx.services.call("ai", "homes").catch(() => []),
  ]).then(
    ([settings, homes]) => {
      for (const item of homes)
        if (item.available)
          home.add(new Option(item.label + " (" + item.kind + ")", item.id));
      display(settings);
      status.textContent = "";
    },
    (error) => {
      status.textContent = `Could not load the settings: ${errorText(error)}`;
    },
  );

  return {
    update(next) {
      latest = next;
    },
    dispose() {
      stop();
      el.replaceChildren();
    },
  };
}

export default {
  apply(ctx) {
    ctx.session.toggle({
      label: "Turn notes",
      icon: "notebook-pen",
      indicator: "trailing",
    });
    // The app's default tip: phase, reason and the "Clear notes" action.
    ctx.session.tip();

    // Route configuration proposals to this plugin's own settings service.
    const ai = {
      preset:
        "Help with Turn notes. Its session toggle records an excerpt after each turn. Settings controls the number kept per session and optional AI summaries. Curl the live Turn notes documentation and configuration URLs below if you need to inspect settings or endpoints. Only the user can enable summaries in Settings.",
      suggestions: ["Keep the last 30 notes", "How do I enable summaries?"],
      actions: [
        {
          id: "configure",
          label: "Save note limit",
          description:
            'Set the number of notes to keep per session, an integer from 1 to 200. Use args {"limit":30}.',
          async run({ limit }) {
            const saved = await ctx.server.call("saveSettings", { limit });
            return "Keeping up to " + saved.limit + " notes per session.";
          },
        },
      ],
    };
    ctx.panes.register("right", {
      ai,
      id: PANE_ID,
      title: "Turn notes",
      description: "Notes of this session's finished turns",
      icon: "notebook-pen",
      order: 90,
      requiresSession: true,
      isolation: "shadow",
      component: { mount: (el, props) => mountPane(ctx, el, props) },
    });

    ctx.settings.register({
      ai: { ...ai, scope: "home" },
      title: "Turn notes",
      description: "How many notes Turn notes keeps per session.",
      isolation: "shadow",
      component: { mount: (el, props) => mountSettings(ctx, el, props) },
    });

    ctx.commands.register({
      id: "turn-notes",
      title: "Turn notes",
      description: "Show this session's turn notes",
      requiresSession: true,
      run: () => {
        ctx.navigate.pane("right", PANE_ID);
      },
    });
  },
};
