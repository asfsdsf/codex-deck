export const BRIDGE_VERSION: string;
export const BRIDGE_SERVICE: string;
export const BRIDGE_HOST: string;
export const BRIDGE_PORT: number;
export const EXTENSION_ID: string;
export const EXTENSION_ORIGIN: string;
export function allowedExtensionOrigins(): string[];
export function stateDir(): string;
export function tokenPath(): string;
export function deckInfoPath(): string;
export function logPath(): string;
export function readOrCreateToken(): string;
export function readDeckInfo(): {
  url?: string;
  defaultCwd?: string;
  updatedAt?: number;
} | null;
export function writeDeckInfo(info: { url: string; defaultCwd?: string }): void;
export function helperSettings(): Record<string, unknown>;
export function bridgeUrl(path?: string): string;
export function fetchBridgeStatus(
  timeoutMs?: number,
): Promise<Record<string, any> | null>;
export function bridgeScript(): string;
export function ensureBridge(options?: {
  timeoutMs?: number;
}): Promise<Record<string, any>>;
