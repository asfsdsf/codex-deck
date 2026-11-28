import type { ViewProps } from "../../plugin-sdk";
import PluginsAdmin from "../../web/components/plugins-admin";

export default function ManagerView({ context }: ViewProps) {
  return (
    <PluginsAdmin
      homeId={context.homeId}
      threadId={context.threadId}
      cwd={context.cwd}
    />
  );
}
