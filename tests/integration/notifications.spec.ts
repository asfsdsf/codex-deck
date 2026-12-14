import { test, expect } from "./helpers/codex-deck-fixture";
import { CodexDeckPage } from "./pages/codex-deck-page";
import type { Page } from "@playwright/test";

async function openNotifications(page: Page, url: string) {
  await new CodexDeckPage(page).goto(url);
  await page.getByRole("button", { name: "Codex Deck settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await dialog
    .getByRole("button", { name: "Notifications", exact: true })
    .click();
  return dialog;
}

test("blocked notifications explain how to restore permission", async ({
  page,
  app,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(Notification, "permission", { value: "denied" });
  });
  const dialog = await openNotifications(page, app.baseURL);
  await expect(dialog.getByText("Blocked by browser settings")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Enable notifications" }),
  ).toBeDisabled();
});

test("a device can opt in, save choices, reload, and opt out", async ({
  page,
  app,
}) => {
  // Use the real service worker and plugin, with a local stand-in for the push provider.
  await page.addInitScript(() => {
    // Start from "not asked yet": headless browsers deny by default.
    let permission: NotificationPermission = "default";
    Object.defineProperty(Notification, "permission", {
      get: () => permission,
    });
    Object.defineProperty(Notification, "requestPermission", {
      value: async () => (permission = "granted"),
    });
    const sub = {
      endpoint: "https://fcm.googleapis.com/fcm/send/fixture",
      options: {},
      toJSON: () => ({
        endpoint: sub.endpoint,
        keys: { auth: "A".repeat(22), p256dh: "A".repeat(87) },
      }),
      unsubscribe: async () => {
        localStorage.removeItem("push-fixture");
        return true;
      },
    };
    Object.defineProperties(PushManager.prototype, {
      subscribe: {
        value: async () => {
          localStorage.setItem("push-fixture", "on");
          return sub;
        },
      },
      getSubscription: {
        value: async () => (localStorage.getItem("push-fixture") ? sub : null),
      },
    });
  });
  const dialog = await openNotifications(page, app.baseURL);
  await expect(dialog.getByText("Off for this device")).toBeVisible();
  await dialog.getByRole("button", { name: "Enable notifications" }).click();
  await expect(dialog.getByText("On for this device")).toBeVisible();
  const questions = dialog.getByRole("checkbox", {
    name: "Questions and forms",
  });
  await questions.uncheck();
  await expect(questions).not.toBeChecked();
  await expect(questions).toBeEnabled();
  await openNotifications(page, app.baseURL);
  await expect(dialog.getByText("On for this device")).toBeVisible();
  await expect(questions).not.toBeChecked();
  await dialog.getByRole("button", { name: "Disable notifications" }).click();
  await expect(dialog.getByText("Off for this device")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("push-fixture")))
    .toBeNull();
});

test("a notification opens the matching conversation, with the destination removed from the address", async ({
  page,
  app,
}) => {
  const target = { home: "main", machine: null, session: app.sessions.alpha };
  await page.goto(
    app.baseURL +
      "/#deck-notification=" +
      encodeURIComponent(JSON.stringify(target)),
  );
  await expect(page.getByText("The deployment steps are ready.")).toBeVisible();
  await expect(page).toHaveURL(app.baseURL + "/");
});
