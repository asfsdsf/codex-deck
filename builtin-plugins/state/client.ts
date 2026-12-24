import type { ClientContext, ClientModule } from "../../plugin-sdk";

/**
 * Shipped app state and actions controller: delegates to the shell's default
 * state and actions. Packages can observe/transform state and wrap or replace
 * actions via `ctx.app.register(...)` or `replaces: ["codex-deck.state"]`.
 */
const client: ClientModule = {
  apply(ctx: ClientContext) {
    ctx.app.register({
      id: "controller",
      actions: () => ({}),
    });
  },
};

export default client;
