// Codex Deck bridge — the page half.
//
// While the office is shown inside Codex Deck (a verified embed host), a
// Codex agent gets an "Open in Codex Deck" button above its name tag and in
// its settings window. Pressing it asks Codex Deck to open that agent's
// session in its Codex pane. Outside Codex Deck nothing is shown.

const TEXT = {
  en: {
    open: "Open in Codex Deck",
    openShort: "Codex Deck",
    linked: "Shared with Codex Deck",
    detail:
      "This agent's Codex session is the same session as in Codex Deck's Codex pane. Messages from either side go to one Codex app-server.",
  },
  zh: {
    open: "在 Codex Deck 中打开",
    openShort: "Codex Deck",
    linked: "与 Codex Deck 共享",
    detail:
      "这个智能体的 Codex 会话就是 Codex Deck 的 Codex 面板中的同一个会话。两边发送的消息都进入同一个 Codex app-server。",
  },
};

const CSS = `
.cdb-label-open {
  flex: none;
  height: 34px;
  padding: 0 10px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  pointer-events: auto;
  font: inherit;
  font-size: 12px;
  color: var(--text);
  background: var(--panel);
  border: 1px solid var(--border);
  box-shadow: 0 2px 6px #08060c66;
  cursor: pointer;
}
.cdb-label-open:hover { background: var(--panel-2); border-color: #7cc4e8; }
.cdb-label-open:focus-visible { outline: 2px solid #7cc4e8; outline-offset: 1px; }
.cdb-label-open svg { color: #7cc4e8; }
.cdb-card {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
  margin: 0 0 12px;
  padding: 10px 12px;
  border: 1px solid #7cc4e855;
  background: #7cc4e814;
}
.cdb-card-text { flex: 1 1 220px; min-width: 0; }
.cdb-card-title { color: var(--text); font-weight: 600; }
.cdb-card-detail { color: var(--muted); font-size: 12px; margin-top: 2px; overflow-wrap: anywhere; }
`;

function deckIcon(h) {
  return h(
    "svg",
    {
      width: 14,
      height: 14,
      viewBox: "0 0 16 16",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.6,
      "aria-hidden": true,
      focusable: false,
    },
    h("rect", { x: 1.5, y: 2.5, width: 13, height: 11, rx: 1 }),
    h("path", { d: "M5.5 2.5v11M8 6h4M8 9h3" }),
  );
}

export default {
  apply(ctx) {
    const h = ctx.react.createElement;
    const text = () => TEXT[ctx.language?.language?.() === "zh" ? "zh" : "en"];
    ctx.effect(ctx.style.css(CSS));

    const hostStore = ctx.state(ctx.embed.host());
    ctx.embed.onHost((host) => hostStore.set(host));
    const isDeck = (host) =>
      Boolean(host && host.features?.includes("codex-deck"));

    /** Ask Codex Deck to open the agent's session in its Codex pane. */
    const open = (character) =>
      ctx.embed.post("codex-deck/open-session", {
        threadId: character.sessionId,
        characterId: character.id,
        name: character.name,
        cwd: character.cwd,
      });

    const shareable = (subject) =>
      subject?.kind === "agent" &&
      subject.provider === "codex" &&
      typeof subject.sessionId === "string" &&
      !subject.sessionId.startsWith("pending-");
    // An agent in a Codex home Codex Deck does not have (the office's Codex
    // home plugin) runs on its own: its session is not in Codex Deck.
    const homeOf = (subject) => {
      const path = subject?.pluginData?.["office-codex-home"]?.path;
      return typeof path === "string" ? path : "";
    };
    const sharedHomes = new Map();
    function useInDeck(subject) {
      const path = homeOf(subject);
      const [known, setKnown] = ctx.react.useState(() =>
        path ? (sharedHomes.get(path) ?? null) : true,
      );
      ctx.react.useEffect(() => {
        if (!path) {
          setKnown(true);
          return undefined;
        }
        let live = true;
        setKnown(sharedHomes.get(path) ?? null);
        Promise.resolve(ctx.host?.call?.("shared", { path }))
          .then(
            (shared) => shared === true,
            () => false,
          )
          .then((shared) => {
            sharedHomes.set(path, shared);
            if (live) setKnown(shared);
          });
        return () => {
          live = false;
        };
      }, [path]);
      return known === true;
    }

    // Only the selected agent shows the button, beside its settings button.
    const selectionStore = ctx.state(ctx.office.selection());
    ctx.office.onSelection((selection) => selectionStore.set(selection));

    function LabelOpen({ subject }) {
      const host = ctx.useStore(hostStore);
      const selection = ctx.useStore(selectionStore);
      const inDeck = useInDeck(subject);
      if (!isDeck(host) || !shareable(subject) || !inDeck) return null;
      if (selection?.kind !== "agent" || selection.id !== subject.id)
        return null;
      const t = text();
      return h(
        "button",
        {
          type: "button",
          className: "cdb-label-open",
          title: t.open,
          "aria-label": t.open,
          onClick: (event) => {
            event.stopPropagation();
            open(subject);
          },
        },
        deckIcon(h),
        h("span", null, t.openShort),
      );
    }

    function PanelCard({ character }) {
      const host = ctx.useStore(hostStore);
      const inDeck = useInDeck(character);
      if (!isDeck(host) || !shareable(character) || !inDeck) return null;
      const t = text();
      return h(
        "div",
        { className: "cdb-card" },
        h(
          "div",
          { className: "cdb-card-text" },
          h("div", { className: "cdb-card-title" }, t.linked),
          h("div", { className: "cdb-card-detail" }, t.detail),
        ),
        h(
          "button",
          {
            type: "button",
            className: "pixel-button",
            onClick: () => open(character),
          },
          t.open,
        ),
      );
    }

    ctx.slots.register("label:actions", LabelOpen, {
      id: "open-in-codex-deck",
    });
    ctx.slots.register("panel:header", PanelCard, {
      id: "shared-with-codex-deck",
    });
  },
};
