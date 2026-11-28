/**
 * Plugin test kit. Run `pnpm build:server` in the Codex Deck checkout first;
 * plugin tests import this file by path, e.g.
 *   const { createTestHarness } = await import(`${process.env.CODEX_DECK_DIR}/plugin-sdk/testing.mjs`);
 */
export * from "../dist/plugin-testing.js";
