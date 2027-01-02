import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
    vi.unstubAllEnvs();
});

it("keeps local files on the browser's origin unless PUBLIC_URL is set", async () => {
    vi.stubEnv("S3_HOST", undefined);
    vi.stubEnv("PUBLIC_URL", undefined);
    vi.stubEnv("PORT", "3005");
    const { getPublicUrl } = await import("@/storage/files");
    expect(getPublicUrl("avatars/user.png")).toBe("/files/avatars/user.png");
    vi.stubEnv("PUBLIC_URL", "https://deck.test:8443/");
    expect(getPublicUrl("avatars/user.png")).toBe(
        "https://deck.test:8443/files/avatars/user.png",
    );
});
