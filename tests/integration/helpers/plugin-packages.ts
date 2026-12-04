import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { APIRequestContext } from "@playwright/test";
import type { PluginScope } from "../../../api/plugins/types";
import { testPluginUuid } from "../../unit/test-utils";

export type PluginPackageFiles = Record<string, string>;

export interface PluginPackageManifest {
  id: string;
  name: string;
  version?: string;
  description?: string;
  author?: string;
  server?: string;
  client?: string;
}

/** The files of a package: plugin.json plus the given modules. */
export function pluginPackage(
  manifest: PluginPackageManifest,
  files: PluginPackageFiles,
): PluginPackageFiles {
  return {
    "plugin.json": JSON.stringify(
      {
        uuid: testPluginUuid(manifest.id),
        version: "1.0.0",
        description: manifest.name,
        ...manifest,
      },
      null,
      2,
    ),
    ...files,
  };
}

/** Write a package into a new temporary folder (for the folder picker). */
export async function writePluginFolder(
  files: PluginPackageFiles,
  name = "plugin",
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "codex-deck-plugin-"));
  const folder = join(root, name);
  for (const [path, content] of Object.entries(files)) {
    const target = join(folder, ...path.split("/"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, "utf-8");
  }
  return folder;
}

/** Install a package through the plugin API. */
export async function installPluginPackage(
  request: APIRequestContext,
  baseURL: string,
  files: PluginPackageFiles,
  scope?: PluginScope,
): Promise<void> {
  const response = await request.post(`${baseURL}/api/plugins/install`, {
    data: {
      scope,
      files: Object.entries(files).map(([path, content]) => ({
        path,
        contentBase64: Buffer.from(content).toString("base64"),
      })),
    },
  });
  if (!response.ok())
    throw new Error(
      `Installing the plugin failed (${response.status()}): ${await response.text()}`,
    );
}

export async function setPluginEnabled(
  request: APIRequestContext,
  baseURL: string,
  id: string,
  enabled: boolean,
): Promise<void> {
  const response = await request.post(
    `${baseURL}/api/plugins/${encodeURIComponent(id)}/enabled`,
    { data: { enabled } },
  );
  if (!response.ok())
    throw new Error(
      `Setting ${id} enabled=${enabled} failed: ${await response.text()}`,
    );
}

/** A plugin's snapshot from GET /api/plugins. */
export async function pluginSnapshot(
  request: APIRequestContext,
  baseURL: string,
  id: string,
): Promise<{
  enabled: boolean;
  state: { kind: string; error?: string };
} | null> {
  const list = (await (await request.get(`${baseURL}/api/plugins`)).json()) as {
    plugins: Array<{
      info: { id: string };
      enabled: boolean;
      state: { kind: string; error?: string };
    }>;
  };
  return list.plugins.find((plugin) => plugin.info.id === id) ?? null;
}

/**
 * A client module whose panes, view and settings page are framework-free
 * mountables styled with the --deck-* theme tokens.
 */
export function notesClientModule(options: {
  panes?: Array<{ side: "left" | "right"; id: string; title: string }>;
  layouts?: Array<{ side: "left" | "right"; heading: string }>;
  view?: { id: string; title: string };
  settings?: { title: string };
  heading?: string;
}): string {
  return `
const heading = ${JSON.stringify(options.heading ?? "Notebook contents")};

function mountNotes(ctx, title) {
  return {
    mount(el, props) {
      el.style.color = "var(--deck-fg)";
      el.style.background = "var(--deck-surface)";
      el.style.padding = "12px";
      const h = document.createElement("h2");
      h.textContent = title;
      const thread = document.createElement("p");
      thread.dataset.notesThread = "";
      const note = document.createElement("p");
      note.dataset.notesServer = "";
      el.append(h, thread, note);
      const render = (next) => {
        thread.textContent = "Thread: " + (next.context.threadId ?? "none");
      };
      render(props);
      ctx.server.call("note").then(
        (result) => (note.textContent = result.text),
        (error) => (note.textContent = "Server error: " + error.message),
      );
      return { update: render, dispose: () => el.replaceChildren() };
    },
  };
}

export default {
  apply(ctx) {
    for (const pane of ${JSON.stringify(options.panes ?? [])})
      ctx.panes.register(pane.side, {
        id: pane.id,
        title: pane.title,
        icon: "notebook-pen",
        component: mountNotes(ctx, heading),
      });
    for (const layout of ${JSON.stringify(options.layouts ?? [])})
      ctx.layouts.register(layout.side, {
        component: mountNotes(ctx, layout.heading),
      });
    const view = ${JSON.stringify(options.view ?? null)};
    if (view) {
      ctx.views.register({
        id: view.id,
        title: view.title,
        component: mountNotes(ctx, view.title),
      });
      ctx.commands.register({
        id: view.id,
        title: view.title,
        description: "Open " + view.title,
        run: ({ args }) => ctx.navigate.view(view.id, args),
      });
    }
    const settings = ${JSON.stringify(options.settings ?? null)};
    if (settings)
      ctx.settings.register({
        title: settings.title,
        component: mountNotes(ctx, settings.title),
      });
  },
};
`;
}

/** A server module providing the `note` method the client calls. */
export function notesServerModule(id: string, text = "Saved plugin note") {
  return `
export default {
  provides: [${JSON.stringify(id)}],
  apply(ctx) {
    ctx.provide(
      ${JSON.stringify(id)},
      { note: async () => ({ text: ${JSON.stringify(text)} }) },
      { expose: ["note"] },
    );
  },
};
`;
}
