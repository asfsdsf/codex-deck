import { Bell } from "lucide-react";
import { lazy } from "react";
import type { ClientModule } from "../../plugin-sdk";

const Settings = lazy(() => import("./settings"));
const client: ClientModule = {
  apply(ctx) {
    ctx.settings.register({
      title: "Notifications",
      icon: Bell,
      order: 6,
      description:
        "Get alerts on this device for the selected Codex home, even when the tab is closed. Alerts omit chat and command text.",
      component: Settings,
    });
    ctx.commands.register({
      id: "notifications",
      title: "Notifications",
      description: "Choose when Codex sends push notifications to this device",
      run: () => ctx.navigate.settings(),
    });
  },
};
export default client;
