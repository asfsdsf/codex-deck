import type { ClientModule } from "../../plugin-sdk";
import RightPane from "./right-pane";
import type { RightPaneProps } from "./types";

/** The app's right layout: tabs, split panes and the registered right panes. */
const client: ClientModule = {
  apply(ctx) {
    ctx.layouts.register<RightPaneProps>("right", { component: RightPane });
  },
};

export default client;
