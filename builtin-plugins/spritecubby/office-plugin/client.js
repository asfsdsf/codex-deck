// Codex Deck bridge — the page half.
//
// While the office is shown inside Codex Deck (a verified embed host), an
// agent whose session Codex Deck has gets an "Open in Codex Deck" button
// above its name tag and in its settings window: a Codex agent (its session
// is shared with Codex Deck's Codex pane), or another agent whose provider's
// sessions one of Codex Deck's agent homes keeps (DeepSeek harness,
// Antigravity, …). Pressing it asks Codex Deck to open that session. Outside
// Codex Deck nothing is shown.

const TEXT = {
  en: {
    open: "Open in Codex Deck",
    openShort: "Codex Deck",
    linked: "Shared with Codex Deck",
    detail:
      "This agent's Codex session is the same session as in Codex Deck's Codex pane. Messages from either side go to one Codex app-server.",
    agentLinked: "Also in Codex Deck",
    agentDetail: (label) =>
      `Codex Deck's "${label}" agent home has this agent's session. While Codex Deck has it open, the office's next turn may have to wait for it.`,
  },
  zh: {
    open: "在 Codex Deck 中打开",
    openShort: "Codex Deck",
    linked: "与 Codex Deck 共享",
    detail:
      "这个智能体的 Codex 会话就是 Codex Deck 的 Codex 面板中的同一个会话。两边发送的消息都进入同一个 Codex app-server。",
    agentLinked: "也在 Codex Deck 中",
    agentDetail: (label) =>
      `Codex Deck 的“${label}”智能体主目录中也有这个智能体的会话。Codex Deck 打开它期间，办公室的下一轮可能需要等它。`,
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

    /** Ask Codex Deck to open the agent's session (in its Codex pane, or its agent home). */
    const open = (character) =>
      ctx.embed.post("codex-deck/open-session", {
        threadId: character.sessionId,
        characterId: character.id,
        name: character.name,
        cwd: character.cwd,
        provider: character.provider,
      });

    const shareable = (subject) =>
      subject?.kind === "agent" &&
      typeof subject.provider === "string" &&
      typeof subject.sessionId === "string" &&
      subject.sessionId !== "" &&
      !subject.sessionId.startsWith("pending-");
    // What to ask the office half (`shared`): a Codex agent in a Codex home
    // Codex Deck may not have (the office's Codex home plugin), or another
    // agent, whose session only an agent home for its provider has. A Codex
    // agent without a home of its own runs in Codex Deck's: nothing to ask.
    const CODEX_SHARED = { kind: "codex" };
    const queryOf = (subject) => {
      if (subject?.provider !== "codex")
        return { provider: String(subject?.provider ?? "") };
      const path = subject?.pluginData?.["office-codex-home"]?.path;
      return typeof path === "string" && path
        ? { provider: "codex", path }
        : null;
    };
    const known = new Map();
    /** Where Codex Deck has the subject's session (`{ kind, label? }`), or null. */
    function useInDeck(subject) {
      const query = queryOf(subject);
      const key = query ? `${query.provider}\n${query.path ?? ""}` : "";
      const [shared, setShared] = ctx.react.useState(() =>
        query ? (known.get(key) ?? null) : CODEX_SHARED,
      );
      ctx.react.useEffect(() => {
        if (!key) {
          setShared(CODEX_SHARED);
          return undefined;
        }
        let live = true;
        setShared(known.get(key) ?? null);
        Promise.resolve(ctx.host?.call?.("shared", queryOf(subject)))
          .then(
            (answer) =>
              answer && typeof answer === "object" && answer.kind
                ? answer
                : null,
            () => null,
          )
          .then((answer) => {
            known.set(key, answer);
            if (live) setShared(answer);
          });
        return () => {
          live = false;
        };
      }, [key]);
      return shared;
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
      const agent = inDeck.kind === "agent";
      return h(
        "div",
        { className: "cdb-card" },
        h(
          "div",
          { className: "cdb-card-text" },
          h(
            "div",
            { className: "cdb-card-title" },
            agent ? t.agentLinked : t.linked,
          ),
          h(
            "div",
            { className: "cdb-card-detail" },
            agent ? t.agentDetail(inDeck.label ?? "") : t.detail,
          ),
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
