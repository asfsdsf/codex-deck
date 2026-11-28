/**
 * Session context: adds one block of developer instructions to every new
 * session through the `session/before-first-message` transform. The user's
 * message stays as typed.
 *
 * It injects no `lease`: the transform must run in whichever Codex Deck
 * process the browser sends the first message through.
 */
export const LABEL = "Adding session context…";
export const DEFAULT_TEXT =
  "Prefer small, reviewable changes and explain each one.";

export default {
  config: {
    /** The stored configuration (PUT /api/plugins/session-context/config), or undefined. */
    parse(input) {
      const text = input?.text ?? DEFAULT_TEXT;
      if (typeof text !== "string" || !text.trim())
        throw new Error("config.text must be nonempty text.");
      return { text: text.trim() };
    },
  },
  apply(ctx, config) {
    ctx.transform(
      "session/before-first-message",
      (draft, { progress }) => {
        progress("Writing the session's instructions");
        const where = draft.cwd
          ? `\nThe working directory is ${draft.cwd}.`
          : "";
        return { ...draft, context: [...draft.context, config.text + where] };
      },
      { order: 50, label: LABEL },
    );
  },
};
