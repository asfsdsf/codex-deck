/**
 * Child process for the cross-process storage test: reports "ready", waits
 * for a message, then runs `count` concurrent increments of "counter".
 */
import { createPluginStorage } from "../../../../api/plugins/storage";

const [dir, countArg] = process.argv.slice(2);
const count = Number(countArg);
const storage = createPluginStorage(dir);

function reply(message: unknown): void {
  process.send?.(message, () => process.disconnect?.());
}

process.once("message", () => {
  Promise.all(
    Array.from({ length: count }, () =>
      storage.update<number>("counter", (current) => (current ?? 0) + 1),
    ),
  ).then(
    () => reply({ ok: true }),
    (error: unknown) => {
      process.exitCode = 1;
      reply({ ok: false, error: String(error) });
    },
  );
});

process.send?.({ ready: true });
