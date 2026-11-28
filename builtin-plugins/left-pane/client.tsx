import type { ClientModule } from "../../plugin-sdk";
import LeftPane, { type LeftPaneProps } from "./left-pane";

/** The app's left layout: pane navigation around the shell's left chrome. */
const client: ClientModule = {
  apply(ctx) {
    ctx.layouts.register<LeftPaneProps>("left", { component: LeftPane });
  },
};

export default client;
