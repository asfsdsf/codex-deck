/**
 * `chat`: structured completions from the user's registered chat providers,
 * without exposing their credentials. `codex`: the main app-server facade,
 * minus the methods that drive turns.
 */
import { PluginError } from "../errors";
import type { PluginContext } from "../types";
import type {
  ChatService,
  CodexFacadeBlocked,
  CodexFacadeService,
  CoreDeps,
} from "./types";
import { identifier, record } from "./util";

export function createChatService(
  ctx: PluginContext,
  deps: CoreDeps,
): ChatService {
  return {
    async providers() {
      return (await deps.llm.providers()).map((provider) => ({
        id: provider.id,
        label: provider.label,
        model: provider.model ?? null,
        reasoningEffort: provider.reasoningEffort ?? null,
      }));
    },
    async complete(input, options) {
      const params = record(input, "input");
      const providerId = identifier(params.providerId, "providerId");
      const { instructions, prompt } = params;
      if (
        instructions !== undefined &&
        instructions !== null &&
        typeof instructions !== "string"
      )
        throw new PluginError(
          "invalid-input",
          "instructions must be a string.",
        );
      if (typeof prompt !== "string" || !prompt.trim())
        throw new PluginError("invalid-input", "prompt must be nonempty.");
      const schema = record(params.schema, "schema");
      const signal = options?.signal
        ? AbortSignal.any([ctx.signal, options.signal])
        : ctx.signal;
      const result = await deps.llm.complete(
        {
          providerId,
          // Blank instructions send the prompt as the only message.
          instructions:
            typeof instructions === "string" && instructions.trim()
              ? instructions
              : "",
          prompt,
          schema,
        },
        signal,
      );
      return typeof result.content === "string"
        ? { status: result.status, content: result.content }
        : { status: result.status };
    },
  };
}

const BLOCKED: ReadonlySet<string> = new Set<CodexFacadeBlocked>([
  "sendMessage",
  "compactThread",
  "compactThenQueueMessage",
  "interruptThread",
  "startThreadQueueMessage",
  "implementPlanInFreshThread",
]);

/**
 * A live view of `deps.codexFacade()`: methods resolve the current facade on
 * every call, so an app-server restart is picked up.
 */
export function createCodexFacade(deps: CoreDeps): CodexFacadeService {
  const current = () => deps.codexFacade() as Record<string, unknown>;
  return new Proxy({} as CodexFacadeService, {
    get(_target, property) {
      if (typeof property !== "string" || BLOCKED.has(property))
        return undefined;
      const value = current()[property];
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const facade = current();
        const method = facade[property];
        if (typeof method !== "function")
          throw new PluginError(
            "service-unavailable",
            `codex.${property} is not available.`,
          );
        return (method as (...input: unknown[]) => unknown).apply(facade, args);
      };
    },
    has(_target, property) {
      return (
        typeof property === "string" &&
        !BLOCKED.has(property) &&
        property in current()
      );
    },
  });
}
