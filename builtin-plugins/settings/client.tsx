import { lazy } from "react";
import { partsClient } from "../parts";

export default partsClient({
  "app.settings": lazy(() => import("../../web/components/config-modal")),
});
