import type { Context, Hono } from "hono";
import { createSerializedRunner } from "../serialized-runner";
import { resolveConversationHoverSettings } from "../conversation-hover-settings";
import {
  describeIgnoredHomeConfigKeys,
  loadCodexDeckConfig,
  loadCodexDeckHomeConfig,
  MAX_CODEX_DECK_CONFIG_BYTES,
  parseConfigToml,
  readCodexDeckHomeConfigFile,
  writeCodexDeckHomeConfigFile,
  type CodexDeckConfig,
  type CodexDeckHomeConfigFile,
  type CodexDeckMainHomeSource,
  type LoadedCodexDeckConfig,
} from "../config";
import {
  MAIN_CODEX_HOME_ID,
  type ResolvedCodexHome,
} from "../codex-home-registry";
import type {
  CodexDeckConfigFileResponse,
  CodexDeckConfigWriteRequest,
  CodexDeckConfigWriteResponse,
  CodexDeckHomeSettings,
  CodexHomeConfigFileResponse,
  CodexHomeConfigWriteResponse,
  CodexHomeDescriptor,
} from "../storage";
import { responseStatusForError, toErrorMessage } from "./utils";

export interface CodexDeckConfigApplyResult {
  appliedKeys: string[];
  restartRequiredKeys: string[];
  homes: CodexHomeDescriptor[];
  mainHomeId: string;
}

export interface ConfigRouteOptions {
  codexHome: string;
  /** What selected `codexHome`; omitted when it is not known. */
  codexHomeSource?: CodexDeckMainHomeSource;
  applyConfig: (
    previousConfig: CodexDeckConfig,
    nextConfig: CodexDeckConfig,
  ) => Promise<CodexDeckConfigApplyResult>;
  /** Additional Codex homes, whose own file sets per-home settings. */
  homes?: {
    get: (homeId: string) => ResolvedCodexHome | null;
    /** Applies a saved home file; configs are that file alone. */
    apply: (
      homeId: string,
      previousConfig: CodexDeckConfig,
      nextConfig: CodexDeckConfig,
    ) => Promise<CodexDeckConfigApplyResult>;
  };
}

const CONFIG_CONFLICT_ERROR =
  "Config changed after it was opened. Reload it before applying your changes.";

/** The settings an additional home's own file may set. */
export function pickCodexDeckHomeSettings(
  config: CodexDeckConfig,
): CodexDeckHomeSettings {
  const settings: CodexDeckHomeSettings = {};
  for (const key of [
    "translationBackend",
    "translationCommand",
    "translationProvider",
    "translationPrompt",
  ] as const) {
    if (config[key] !== undefined)
      Object.assign(settings, { [key]: config[key] });
  }
  if (config.proxy) settings.proxy = config.proxy;
  return settings;
}

async function readWriteRequest(
  c: Context,
): Promise<CodexDeckConfigWriteRequest | Response> {
  let body: Partial<CodexDeckConfigWriteRequest> | null = null;
  try {
    body = (await c.req.json()) as Partial<CodexDeckConfigWriteRequest>;
  } catch {
    return c.json({ error: "Request body must be valid JSON" }, 400);
  }
  if (!body || typeof body.content !== "string") {
    return c.json({ error: "content must be a string" }, 400);
  }
  if (typeof body.revision !== "string" || !body.revision.trim()) {
    return c.json({ error: "revision must be a non-empty string" }, 400);
  }
  if (body.content.includes("\0")) {
    return c.json({ error: "content must not contain null bytes" }, 400);
  }
  if (Buffer.byteLength(body.content, "utf-8") > MAX_CODEX_DECK_CONFIG_BYTES) {
    return c.json(
      {
        error: `content must be at most ${MAX_CODEX_DECK_CONFIG_BYTES} bytes`,
      },
      413,
    );
  }
  return { content: body.content, revision: body.revision };
}

export function registerConfigRoutes(
  app: Hono,
  options: ConfigRouteOptions,
): void {
  const runSerialized = createSerializedRunner();
  const describeLoadedConfig = (loaded: LoadedCodexDeckConfig) => ({
    effectiveConfig: loaded.config,
    warnings: loaded.warnings,
    ...(options.codexHomeSource
      ? {
          mainCodexHome: {
            path: options.codexHome,
            source: options.codexHomeSource,
          },
        }
      : {}),
    hoverSettings: resolveConversationHoverSettings(
      loaded.config.conversationHover,
    ),
  });

  app.get("/api/codex-deck/config", async (c) => {
    try {
      const file = await readCodexDeckHomeConfigFile(options.codexHome);
      const loaded = loadCodexDeckConfig(options.codexHome);
      const response: CodexDeckConfigFileResponse = {
        ...file,
        ...describeLoadedConfig(loaded),
      };
      return c.json(response);
    } catch (error) {
      return c.json(
        { error: toErrorMessage(error) },
        responseStatusForError(error),
      );
    }
  });

  app.post("/api/codex-deck/config", async (c) => {
    const body = await readWriteRequest(c);
    if (body instanceof Response) return body;

    try {
      const response = await runSerialized(async () => {
        const currentFile = await readCodexDeckHomeConfigFile(
          options.codexHome,
        );
        if (currentFile.revision !== body.revision) {
          return null;
        }
        const previousConfig = loadCodexDeckConfig(options.codexHome).config;
        const file = await writeCodexDeckHomeConfigFile(
          options.codexHome,
          body.content,
        );
        const loaded = loadCodexDeckConfig(options.codexHome);
        const nextConfig = loaded.config;
        const applied = await options.applyConfig(previousConfig, nextConfig);
        return {
          ok: true,
          ...file,
          ...applied,
          ...describeLoadedConfig(loaded),
        } satisfies CodexDeckConfigWriteResponse;
      });

      if (!response) {
        return c.json({ error: CONFIG_CONFLICT_ERROR }, 409);
      }
      return c.json(response);
    } catch (error) {
      return c.json(
        { error: toErrorMessage(error) },
        responseStatusForError(error),
      );
    }
  });

  // An additional home's own codex-deck/config.toml. Only its translation_*
  // keys and [proxy] apply; the rest come from the main config.
  const resolveHome = (
    homeId: string,
  ):
    | { home: ResolvedCodexHome }
    | { error: string; status: 400 | 404 | 409 } => {
    if (homeId === MAIN_CODEX_HOME_ID) {
      return { error: "The main Codex home uses Main settings.", status: 400 };
    }
    const home = options.homes?.get(homeId) ?? null;
    if (!home) {
      return { error: `Unknown Codex home: ${homeId}`, status: 404 };
    }
    if (!home.available || !home.path) {
      return {
        error: home.unavailableReason || "This Codex home is unavailable.",
        status: 409,
      };
    }
    return { home };
  };
  const describeHomeFile = (
    home: ResolvedCodexHome,
    file: CodexDeckHomeConfigFile,
  ): CodexHomeConfigFileResponse => {
    const warning = describeIgnoredHomeConfigKeys(
      file.path,
      parseConfigToml(file.content),
      "additional",
    );
    return {
      ...file,
      homeId: home.id,
      label: home.label,
      mainSettings: pickCodexDeckHomeSettings(
        loadCodexDeckConfig(options.codexHome).config,
      ),
      warnings: warning ? [warning] : [],
    };
  };

  app.get("/api/codex-deck/config/homes/:homeId", async (c) => {
    const resolved = resolveHome(c.req.param("homeId"));
    if ("error" in resolved) {
      return c.json({ error: resolved.error }, resolved.status);
    }
    try {
      const file = await readCodexDeckHomeConfigFile(resolved.home.path);
      return c.json(describeHomeFile(resolved.home, file));
    } catch (error) {
      return c.json(
        { error: toErrorMessage(error) },
        responseStatusForError(error),
      );
    }
  });

  app.post("/api/codex-deck/config/homes/:homeId", async (c) => {
    const resolved = resolveHome(c.req.param("homeId"));
    if ("error" in resolved) {
      return c.json({ error: resolved.error }, resolved.status);
    }
    const { home } = resolved;
    const body = await readWriteRequest(c);
    if (body instanceof Response) return body;

    try {
      const response = await runSerialized(async () => {
        const currentFile = await readCodexDeckHomeConfigFile(home.path);
        if (currentFile.revision !== body.revision) {
          return null;
        }
        const previousConfig = loadCodexDeckHomeConfig(home.path);
        const file = await writeCodexDeckHomeConfigFile(
          home.path,
          body.content,
        );
        const applied = await options.homes!.apply(
          home.id,
          previousConfig,
          loadCodexDeckHomeConfig(home.path),
        );
        return {
          ok: true,
          ...describeHomeFile(home, file),
          ...applied,
        } satisfies CodexHomeConfigWriteResponse;
      });

      if (!response) {
        return c.json({ error: CONFIG_CONFLICT_ERROR }, 409);
      }
      return c.json(response);
    } catch (error) {
      return c.json(
        { error: toErrorMessage(error) },
        responseStatusForError(error),
      );
    }
  });
}
