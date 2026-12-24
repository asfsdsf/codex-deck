import type { ClientContext, ClientModule } from "../../plugin-sdk";

/**
 * Shipped transport layer: delegates to the active local or remote transport.
 * Packages can wrap or replace it via `ctx.transport.register(...)` or
 * `replaces: ["codex-deck.transport"]`.
 */
const client: ClientModule = {
  apply(ctx: ClientContext) {
    ctx.transport.register({
      id: "transport",
      create: () => ({}),
    });
  },
};

export default client;
