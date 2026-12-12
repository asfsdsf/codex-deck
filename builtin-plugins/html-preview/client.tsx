import { lazy } from "react";
import type { ClientModule } from "../../plugin-sdk";

const HtmlPreview = lazy(() => import("./html-preview"));

/** HTML files open rendered in the Files pane; Code shows their source. */
const client: ClientModule = {
  apply(ctx) {
    ctx.fileViewers.register({
      id: "html",
      title: "Preview",
      extensions: [".html", ".htm"],
      component: HtmlPreview,
    });
  },
};

export default client;
