import { useEffect } from "react";
import {
  resolveVisualViewportOffsets,
  shouldUseTopSafeAreaInset,
} from "../viewport-insets";
import { watchFullscreenOrientation } from "../fullscreen-orientation";

/** Keep the app aligned with the visual viewport and the on-screen keyboard. */
export function useAppViewport() {
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const root = document.documentElement;
    let animationFrameId: number | null = null;
    const settleTimeoutIds = new Set<number>();
    const SETTLE_DELAYS_MS = [120, 320];

    const syncViewportMetrics = () => {
      animationFrameId = null;
      const viewport = window.visualViewport;
      const layoutViewportHeight = window.innerHeight;
      const viewportOffsets = resolveVisualViewportOffsets({
        layoutHeight: layoutViewportHeight,
        visualHeight: viewport ? viewport.height : layoutViewportHeight,
        visualOffsetTop: viewport ? viewport.offsetTop : 0,
      });

      if (Number.isFinite(layoutViewportHeight) && layoutViewportHeight > 0) {
        root.style.setProperty(
          "--app-viewport-height",
          `${Math.round(layoutViewportHeight)}px`,
        );
      }

      root.style.setProperty(
        "--app-viewport-offset-top",
        `${Math.round(viewportOffsets.top)}px`,
      );
      root.style.setProperty(
        "--app-viewport-offset-bottom",
        `${Math.round(viewportOffsets.bottom)}px`,
      );

      const useTopSafeAreaInset = shouldUseTopSafeAreaInset({
        userAgent: window.navigator.userAgent || "",
        edgeToEdgeDisplay:
          Boolean(document.fullscreenElement) ||
          (window.navigator as Navigator & { standalone?: boolean })
            .standalone === true ||
          (typeof window.matchMedia === "function" &&
            window.matchMedia(
              "(display-mode: standalone), (display-mode: fullscreen), (display-mode: minimal-ui)",
            ).matches),
        innerHeight: layoutViewportHeight,
        screenHeight: window.screen?.height ?? 0,
      });
      if (useTopSafeAreaInset) {
        root.removeAttribute("data-ignore-top-safe-area");
      } else {
        root.setAttribute("data-ignore-top-safe-area", "");
      }
    };

    const scheduleViewportSync = () => {
      if (animationFrameId !== null) {
        return;
      }
      animationFrameId = window.requestAnimationFrame(syncViewportMetrics);
    };

    const scheduleViewportSyncWithSettling = () => {
      scheduleViewportSync();
      for (const delayMs of SETTLE_DELAYS_MS) {
        const timeoutId = window.setTimeout(() => {
          settleTimeoutIds.delete(timeoutId);
          scheduleViewportSync();
        }, delayMs);
        settleTimeoutIds.add(timeoutId);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        scheduleViewportSyncWithSettling();
      }
    };

    scheduleViewportSyncWithSettling();
    window.addEventListener("resize", scheduleViewportSyncWithSettling);
    window.addEventListener(
      "orientationchange",
      scheduleViewportSyncWithSettling,
    );
    window.addEventListener("focus", scheduleViewportSyncWithSettling);
    window.addEventListener("pageshow", scheduleViewportSyncWithSettling);
    document.addEventListener("focusin", scheduleViewportSyncWithSettling);
    document.addEventListener("focusout", scheduleViewportSyncWithSettling);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.visualViewport?.addEventListener("resize", scheduleViewportSync);
    window.visualViewport?.addEventListener("scroll", scheduleViewportSync);
    document.addEventListener("fullscreenchange", scheduleViewportSync);

    return () => {
      if (animationFrameId !== null) {
        window.cancelAnimationFrame(animationFrameId);
      }
      for (const timeoutId of settleTimeoutIds) {
        window.clearTimeout(timeoutId);
      }
      settleTimeoutIds.clear();
      window.removeEventListener("resize", scheduleViewportSyncWithSettling);
      window.removeEventListener(
        "orientationchange",
        scheduleViewportSyncWithSettling,
      );
      window.removeEventListener("focus", scheduleViewportSyncWithSettling);
      window.removeEventListener("pageshow", scheduleViewportSyncWithSettling);
      document.removeEventListener("focusin", scheduleViewportSyncWithSettling);
      document.removeEventListener(
        "focusout",
        scheduleViewportSyncWithSettling,
      );
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.visualViewport?.removeEventListener(
        "resize",
        scheduleViewportSync,
      );
      window.visualViewport?.removeEventListener(
        "scroll",
        scheduleViewportSync,
      );
      document.removeEventListener("fullscreenchange", scheduleViewportSync);
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    return watchFullscreenOrientation({
      document,
      orientation: window.screen?.orientation,
      now: () => performance.now(),
    });
  }, []);
}
