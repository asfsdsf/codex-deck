import { getCodexThreadState } from "./api";
import { isAudioDataUrl } from "./voice/voice-support";

export function codexMessageInput(
  normalizedText: string,
  normalizedImages: string[],
) {
  const input: Array<
    | { type: "text"; text: string }
    | { type: "image"; url: string }
    | { type: "audio"; url: string }
  > = [
    ...(normalizedText.length > 0
      ? ([{ type: "text", text: normalizedText }] as const)
      : []),
    ...normalizedImages.map(
      (url) =>
        ({ type: isAudioDataUrl(url) ? "audio" : "image", url }) as const,
    ),
  ];
  return input;
}
export async function waitForInterruptedTurn(
  sessionId: string,
  homeId?: string,
) {
  // interruptCodexThread resolves once turn/interrupt is acknowledged;
  // poll briefly in case the app-server still reports the turn active.
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      const state = await getCodexThreadState(sessionId, undefined, { homeId });
      if (!state.isGenerating) {
        break;
      }
    } catch {
      // Ignore transient polling errors.
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}
