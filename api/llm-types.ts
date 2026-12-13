/**
 * Where a chat provider's requests go: through the proxy in Main settings
 * (the default), through the provider's own proxy, or directly.
 */
export type LlmProviderProxyMode = "main" | "custom" | "off";

export interface LlmProviderInput {
  label: string;
  url: string;
  model: string;
  reasoningEffort?: string;
  apiKey?: string;
  /** Saved only when it is not "main". */
  proxyMode?: LlmProviderProxyMode;
  /** The provider's own proxy URL, saved only when `proxyMode` is "custom". */
  proxyUrl?: string;
}

export interface LlmProviderSettings extends Omit<
  LlmProviderInput,
  "apiKey" | "proxyMode"
> {
  hasApiKey: boolean;
  revision: string;
  proxyMode: LlmProviderProxyMode;
}

export interface LlmTurn {
  requestId: string;
  startedAt: number;
  user: string;
  model?: string;
  reasoningEffort?: string;
  assistant?: string;
  thinking?: string;
  error?: string;
}

export interface LlmConversationSummary {
  id: string;
  title: string;
  updatedAt: number;
}

export interface LlmConversation extends LlmConversationSummary {
  turns: LlmTurn[];
}
