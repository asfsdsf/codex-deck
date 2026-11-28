/**
 * Adapters from the real app-server client to the core's dependency shapes.
 * The app-server reports a missing thread only through its error message;
 * this is the one place that reads it, turning it into a `not-found` code.
 */
import {
  CodexAppServerRpcError,
  CodexAppServerTransportError,
  type CodexAppServerClient,
  type CodexAppServerClientFacade,
} from "../../codex-app-server";
import { APP_SERVER_OVERLOADED_ERROR_CODE } from "../../server/utils";
import { PluginError } from "../errors";
import type { CoreCodexClient } from "./types";

export function isMissingThreadRpcError(error: unknown): boolean {
  return (
    error instanceof CodexAppServerRpcError &&
    /no rollout found for thread id|thread not found|unknown thread/i.test(
      error.message,
    )
  );
}

/** Rethrow a missing-thread app-server error as a `not-found` PluginError. */
export async function missingThreadAsNotFound<T>(
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isMissingThreadRpcError(error))
      throw new PluginError("not-found", (error as Error).message);
    throw error;
  }
}

type AppServerClient = Pick<
  CodexAppServerClient,
  | "createThread"
  | "readPluginSession"
  | "sendMessage"
  | "interruptThread"
  | "subscribeAppServerEvents"
  | "close"
>;

/** A dedicated home client as `CoreDeps.codexClientForHome` returns it. */
export function coreCodexClient(client: AppServerClient): CoreCodexClient {
  return {
    createThread: (input) => client.createThread(input),
    readPluginSession: (threadId) =>
      missingThreadAsNotFound(() => client.readPluginSession(threadId)),
    sendMessage: (input) => client.sendMessage(input),
    interruptThread: (threadId, expectedTurnId) =>
      client.interruptThread(threadId, expectedTurnId),
    subscribeAppServerEvents: (listener) =>
      client.subscribeAppServerEvents(listener),
    close: () => client.close(),
  };
}

/** Transient app-server failures keep their 503 across the service boundary. */
function transientAsUnavailable(error: unknown): unknown {
  if (
    error instanceof CodexAppServerTransportError ||
    (error instanceof CodexAppServerRpcError &&
      error.code === APP_SERVER_OVERLOADED_ERROR_CODE)
  )
    return new PluginError("service-unavailable", error.message);
  return error;
}

const facades = new WeakMap<object, Partial<CodexAppServerClientFacade>>();

/** The main app-server client as `CoreDeps.codexFacade` returns it. */
export function coreCodexFacade(
  client: Partial<CodexAppServerClientFacade>,
): Partial<CodexAppServerClientFacade> {
  let facade = facades.get(client);
  if (!facade) {
    facade = new Proxy(client, {
      get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          let result: unknown;
          try {
            result = (value as (...input: unknown[]) => unknown).apply(
              target,
              args,
            );
          } catch (error) {
            throw transientAsUnavailable(error);
          }
          return result instanceof Promise
            ? result.catch((error: unknown) => {
                throw transientAsUnavailable(error);
              })
            : result;
        };
      },
    });
    facades.set(client, facade);
  }
  return facade;
}
