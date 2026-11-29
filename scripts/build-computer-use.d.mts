/** Types for scripts/build-computer-use.mjs. */

export const APP_NAME: string;
export const BUNDLE_ID: string;
export const EXECUTABLE: string;
export const SIGNING_NAME: string;

export function sourceHash(): string;
export function installedAppPath(): string;

/** Picks the local signing identity's SHA-1 out of `security find-identity` output. */
export function findIdentityIn(listing: string, name?: string): string | null;
/** The local signing identity's SHA-1, or null when there is none. */
export function signingIdentity(): string | null;
/** Creates the local signing identity in the login keychain (on the user's request only). */
export function createSigningIdentity(): {
  identity: string;
  created: boolean;
  name: string;
};

export function build(options?: { out?: string; install?: boolean }): {
  appPath: string;
  installedPath?: string;
  sourceHash: string;
  version: string;
  signing: "local" | "adhoc";
  signingError?: string;
};
