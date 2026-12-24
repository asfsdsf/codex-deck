import { lazy } from "react";
import type { ClientModule, IconProps } from "../../plugin-sdk";
import { FileTypeIcon } from "../../web/components/deepseek/FileTypeIcon";
import { uploadWorkspaceFile } from "../../web/api";
import { bytesToBase64 } from "../../web/bytes-to-base64";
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
      ai: {
        docPath: "/doc/plugins/codex-deck.files",
        preset:
          "Help with the Files pane in Codex Deck. Work relative to the source project's root. For new text files use the create-file proposal below. Curl the live Files documentation URL below if you need workspace file APIs, preview plugins, or right-pane configuration. Explain any missing directory or file access.",
        suggestions: [
          "Create a new file in this directory",
          "How can I edit or preview a file?",
        ],
        actions: [
          {
            id: "create-file",
            label: "Create file",
            description:
              'Create one new UTF-8 file in this workspace. Use args {"path":"relative/path.txt","content":"text"}. Never overwrite a file.',
            async run({ path, content }, context) {
              if (!context.threadId && !context.workflowKey)
                throw new Error("Select a workspace and reopen Files.");
              if (
                typeof path !== "string" ||
                !path.trim() ||
                typeof content !== "string"
              )
                throw new Error("A file name and text content are required.");
              const bytes = new TextEncoder().encode(content);
              await uploadWorkspaceFile(context, path, bytesToBase64(bytes));
              return "Created " + path;
            },
          },
        ],
      },
      icon: FilesIcon,
      order: 10,
      component: shellPiece(FilesView),
    });
  },
};

export default client;
