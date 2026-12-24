import type {
  ClientContext,
  ClientModule,
  DeckComponentProps,
  UiPiece,
} from "../plugin-sdk";
import type { ShellComponents } from "../web/plugin-host/shell-components";

/** A client module that registers the shipped version of parts of the app. */
export function partsClient(components: ShellComponents): ClientModule {
  return {
    apply(ctx: ClientContext) {
      for (const [name, component] of Object.entries(components))
        ctx.components.register(name, {
          component: component as unknown as UiPiece<
            DeckComponentProps<string>
          >,
        });
    },
  };
}
