import type { ClientModule } from "../../plugin-sdk";
import { shellPiece } from "../client-types";
import { createAgentsPane, createSessionChip } from "./agents-pane";
import { SETTINGS_ID, createOfficeView } from "./office-view";
import { createSettingsPage } from "./settings-page";
import { PANE_ID, SpriteCubbyStore } from "./store";
import { SpriteIcon } from "./ui-parts";

/**
 * SpriteCubby in Codex Deck: a left-pane entry whose center view is the
 * office, the office's agents in the left pane, a chip above conversations
 * that belong to an office agent, a settings page and `/spritecubby`.
 *
 * Jumps go both ways: an agent's Codex button (here or in the office) opens
 * its session in the Codex pane; "Show in office" opens the office on it.
 */
const client: ClientModule = {
  apply(ctx) {
    const store = new SpriteCubbyStore(ctx);
    const openSettings = () => ctx.navigate.settings(SETTINGS_ID);

    ctx.panes.register("left", {
      id: PANE_ID,
      title: "SpriteCubby",
      description: "Your pixel office of agents",
      ai: {
        scope: "home",
        docPath: "/doc/plugins/codex-deck.spritecubby",
        preset:
          "Help set up and use the SpriteCubby office in Codex Deck. Curl the live SpriteCubby documentation and configuration URLs below to inspect settings, proxy routes, and the full SpriteCubby guide. Explain how the office represents agent activity and where to change its settings. Ask about missing connections before diagnosing an absent agent.",
        suggestions: ["Help me set up the office", "Why is an agent missing?"],
      },
      icon: SpriteIcon,
      order: 40,
      component: shellPiece(createAgentsPane(store)),
      main: shellPiece(createOfficeView(store, openSettings)),
      onOpen: () => store.refresh(),
    });

    ctx.settings.register({
      id: SETTINGS_ID,
      title: "SpriteCubby",
      description:
        "Run a SpriteCubby office and share its Codex agents with the Codex pane",
      icon: SpriteIcon,
      component: shellPiece(createSettingsPage(store)),
    });

    ctx.slots.register("session.toolbar", {
      id: "spritecubby-agent",
      component: createSessionChip(store) as never,
    });

    ctx.commands.register({
      id: "spritecubby",
      title: "SpriteCubby",
      description: "Open the SpriteCubby office",
      run: () => {
        ctx.navigate.pane("left", PANE_ID);
      },
    });
  },
};

export default client;
