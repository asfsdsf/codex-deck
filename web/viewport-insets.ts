export interface TopSafeAreaEnvironment {
  userAgent: string;
  /** The page runs as an installed web app or in fullscreen. */
  edgeToEdgeDisplay: boolean;
  innerHeight: number;
  screenHeight: number;
}

/**
 * Whether the page should pad its top by `env(safe-area-inset-top)`.
 *
 * In an Android browser tab the browser's own status bar and toolbar sit
 * above the page, so nothing can cover its top. Some built-in Android
 * browsers still report the status bar height as the top inset, which left
 * an empty band above the app. The inset is kept where the page can really
 * reach the top of the screen: installed web apps, fullscreen, a page as
 * tall as the screen, and every non-Android browser.
 */
export function shouldUseTopSafeAreaInset(
  environment: TopSafeAreaEnvironment,
): boolean {
  if (!/Android/i.test(environment.userAgent)) {
    return true;
  }
  if (environment.edgeToEdgeDisplay) {
    return true;
  }
  const { innerHeight, screenHeight } = environment;
  if (
    Number.isFinite(innerHeight) &&
    Number.isFinite(screenHeight) &&
    screenHeight > 0 &&
    innerHeight + 1 >= screenHeight
  ) {
    return true;
  }
  return false;
}

/**
 * The room above and below the visual viewport inside the layout viewport,
 * such as what an on-screen keyboard takes. The visual viewport always lies
 * inside the layout viewport, so a browser that reports a larger offset is
 * clamped back to the space that really exists.
 */
export function resolveVisualViewportOffsets(input: {
  layoutHeight: number;
  visualHeight: number;
  visualOffsetTop: number;
}): { top: number; bottom: number } {
  const spare = Math.max(0, input.layoutHeight - input.visualHeight);
  const top = Math.min(spare, Math.max(0, input.visualOffsetTop));
  return { top, bottom: Math.max(0, spare - top) };
}
