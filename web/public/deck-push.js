// Each home and machine uses a separate scope. This worker never intercepts
// page requests. Targets travel in the URL fragment so the relay never sees them.
self.addEventListener("push", (event) => {
  let message;
  try {
    message = event.data?.json();
  } catch {
    message = null;
  }
  const target = message?.target ?? {};
  const item = target.workflow ? "Workflow" : "Codex";
  const body =
    {
      test: "Notifications are working on this device.",
      approval: "Codex needs your approval.",
      question: "Codex has a question for you.",
      completed: item + " finished working.",
      failed: item + " encountered an error.",
    }[message?.category] ?? "You have an update.";
  event.waitUntil(
    self.registration.showNotification("Codex Deck", {
      body,
      icon: "/favicon.png",
      tag: JSON.stringify([
        self.registration.scope,
        message?.category,
        target.session,
        target.workflow,
      ]),
      data: target,
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL("/", self.location.origin);
  const target = event.notification.data;
  if (target?.home)
    url.hash =
      "deck-notification=" + encodeURIComponent(JSON.stringify(target));
  event.waitUntil(self.clients.openWindow(url.href));
});
