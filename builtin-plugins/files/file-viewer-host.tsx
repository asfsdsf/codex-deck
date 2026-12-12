import { useEffect, useMemo, useState } from "react";
import type { SessionFileContentResponse } from "@codex-deck/api";
import type { FileViewerProps } from "../../plugin-sdk";
import type { PluginFileViewerEntry } from "../../web/plugin-host/contributions";
import { PluginMount } from "../../web/plugin-host/mount";
import { useDeckContext } from "../../web/plugin-host/react";
import EmptyState from "../right-pane/empty-state";
import { readWholeText } from "./file-text";

export interface FileViewerHostProps {
  viewer: PluginFileViewerEntry;
  path: string;
  /** The page the Files pane loaded (any page of the file). */
  fileContent: SessionFileContentResponse;
  readPage(
    path: string,
    page: number,
  ): Promise<SessionFileContentResponse | null>;
  readText: FileViewerProps["readText"];
  readDataUrl: FileViewerProps["readDataUrl"];
  openFile: FileViewerProps["openFile"];
}

/** Shows a plugin's file viewer with the whole text of the file. */
export function FileViewerHost({
  viewer,
  path,
  fileContent,
  readPage,
  readText,
  readDataUrl,
  openFile,
}: FileViewerHostProps) {
  const context = useDeckContext();
  const single = fileContent.totalPages <= 1 && fileContent.page <= 1;
  const [whole, setWhole] = useState<{
    source: SessionFileContentResponse;
    content: string | null;
  } | null>(null);

  useEffect(() => {
    if (single) return;
    let current = true;
    void readWholeText(fileContent, (page) => readPage(path, page))
      .catch(() => null)
      .then((content) => {
        if (current) setWhole({ source: fileContent, content });
      });
    return () => {
      current = false;
    };
  }, [single, fileContent, path, readPage]);

  const content = single
    ? fileContent.content
    : whole?.source === fileContent
      ? whole.content
      : undefined;
  const props = useMemo(
    () =>
      context && typeof content === "string"
        ? { context, path, content, readText, readDataUrl, openFile }
        : null,
    [context, path, content, readText, readDataUrl, openFile],
  );

  if (content === null)
    return (
      <EmptyState text="This file is too large to preview. Choose Code to read it." />
    );
  if (!props) return <EmptyState text="Loading preview…" />;
  return (
    <PluginMount<FileViewerProps>
      piece={viewer.component}
      props={props}
      isolation={viewer.isolation}
      pluginId={viewer.pluginId}
      className="h-full min-h-0"
      fallback={<EmptyState text="Loading preview…" />}
    />
  );
}
