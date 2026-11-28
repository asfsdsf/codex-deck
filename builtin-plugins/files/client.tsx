import { lazy } from "react";
import type { ClientModule, IconProps } from "../../plugin-sdk";
import { FileTypeIcon } from "../../web/components/deepseek/FileTypeIcon";
import { shellPiece } from "../client-types";

const FilesView = lazy(() => import("./files-view"));

function FilesIcon({ size, className }: IconProps) {
  return <FileTypeIcon kind="folder" size={size} className={className} />;
}

const client: ClientModule = {
  apply(ctx) {
    ctx.panes.register("right", {
      id: "files",
      title: "Files",
      description: "Browse workspace files",
      icon: FilesIcon,
      order: 10,
      component: shellPiece(FilesView),
    });
  },
};

export default client;
