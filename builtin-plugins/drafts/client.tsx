import type { ClientModule } from "../../plugin-sdk";
import { keepDrafts } from "./drafts";

/** Composers read and write drafts only while this built-in runs. */
const client: ClientModule = {
  apply(ctx) {
    void ctx.effect(() => keepDrafts());
  },
};

export default client;
