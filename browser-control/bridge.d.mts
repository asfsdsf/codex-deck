import type { Server } from "node:http";

export interface BridgeHandle {
  server: Server;
  status(): Record<string, unknown>;
  listen(): Promise<void>;
  close(): void;
}

export function createBridge(options?: {
  port?: number;
  host?: string;
}): BridgeHandle;
