/** The parts of `screen.orientation` this module uses. */
export interface ScreenOrientationControl {
  readonly type: string;
  lock?(orientation: string): Promise<void>;
  unlock?(): void;
}

interface ChangeEventSource {
  addEventListener(type: "change", listener: () => void): void;
  removeEventListener(type: "change", listener: () => void): void;
}

interface FullscreenDocument {
  readonly visibilityState: string;
  readonly fullscreenElement: unknown;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface FullscreenOrientationEnvironment {
  document: FullscreenDocument;
  orientation:
    | (ScreenOrientationControl & Partial<ChangeEventSource>)
    | null
    | undefined;
  now: () => number;
}

/** A lock to the current orientation resolves at once; this only covers a stuck one. */
const LOCK_TIMEOUT_MS = 1500;
/** How long after coming back or entering full screen a rotation is checked. */
export const ORIENTATION_RECHECK_WINDOW_MS = 2000;
/** Enough for the browser turning the screen once more; stops a tug of war. */
export const MAX_ORIENTATION_RELEASES_PER_WINDOW = 3;

/**
 * Hands the screen's rotation back to the phone's own setting.
 *
 * Chrome ignores `unlock()` from a page that took no lock, so this first
 * locks to the orientation the screen already has, which turns nothing, and
 * then unlocks, which leaves the browser following the phone's auto-rotate
 * setting again. Resolves to whether the unlock ran.
 */
export async function releaseScreenOrientation(
  orientation: ScreenOrientationControl | null | undefined,
  timeoutMs = LOCK_TIMEOUT_MS,
): Promise<boolean> {
  if (
    !orientation ||
    typeof orientation.lock !== "function" ||
    typeof orientation.unlock !== "function"
  ) {
    return false;
  }
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      orientation.lock(orientation.type),
      // A lock still pending (the screen was mid-turn) is cancelled by the
      // unlock below.
      new Promise<void>((resolve) => {
        timeoutId = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } catch {
    // Refused: a desktop browser, or the page is not in full screen.
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
  try {
    orientation.unlock();
    return true;
  } catch {
    return false;
  }
}

/**
 * Keeps a full-screen page turning with the phone.
 *
 * Some Android browsers bring a full-screen page back from another app
 * turned to landscape and keep it there however the phone is held. Each
 * time the page comes back, or enters full screen, this hands the rotation
 * back to the phone, and does it again if the screen turns in the next two
 * seconds, in case the browser turns it after the page is shown.
 */
export function watchFullscreenOrientation(
  environment: FullscreenOrientationEnvironment,
): () => void {
  const { document, orientation, now } = environment;
  let windowEndsAt = Number.NEGATIVE_INFINITY;
  let releasesLeft = 0;

  const release = () => {
    if (releasesLeft <= 0 || now() > windowEndsAt) {
      return;
    }
    if (document.visibilityState !== "visible" || !document.fullscreenElement) {
      return;
    }
    releasesLeft -= 1;
    void releaseScreenOrientation(orientation);
  };

  const openWindow = () => {
    windowEndsAt = now() + ORIENTATION_RECHECK_WINDOW_MS;
    releasesLeft = MAX_ORIENTATION_RELEASES_PER_WINDOW;
    release();
  };

  const handleVisibilityChange = () => {
    if (document.visibilityState === "visible") {
      openWindow();
    }
  };
  const handleFullscreenChange = () => {
    if (document.fullscreenElement) {
      openWindow();
    }
  };

  document.addEventListener("visibilitychange", handleVisibilityChange);
  document.addEventListener("fullscreenchange", handleFullscreenChange);
  orientation?.addEventListener?.("change", release);
  return () => {
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    document.removeEventListener("fullscreenchange", handleFullscreenChange);
    orientation?.removeEventListener?.("change", release);
  };
}
