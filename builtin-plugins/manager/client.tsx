import { lazy } from "react";
import type { ClientModule } from "../../plugin-sdk";

const ManagerView = lazy(() => import("./manager-view"));

/** The view id the app opens from its Plugins buttons. */
export const MANAGER_VIEW_ID = "plugins";

const client: ClientModule = {
  apply(ctx) {
    ctx.views.register({
      id: MANAGER_VIEW_ID,
      title: "Plugins",
      component: ManagerView,
    });
    ctx.commands.register({
      id: "plugins",
      title: "Plugins",
      description: "Browse built-in and installed plugins",
      run: () => ctx.navigate.view(MANAGER_VIEW_ID),
    });
  },
};

export default client;
