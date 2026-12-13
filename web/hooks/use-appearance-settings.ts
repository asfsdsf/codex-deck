import { useCallback, useEffect, useState } from "react";
import {
  APPEARANCE_CHANGE_EVENT,
  APPEARANCE_STORAGE_KEY,
  normalizeAppearanceSettings,
  persistAppearance,
  readStoredAppearance,
  type AppearanceSettings,
} from "../appearance";

function readSettings(): AppearanceSettings {
  return readStoredAppearance(
    typeof window === "undefined" ? null : window.localStorage,
  );
}

/**
 * This browser's appearance preferences. Every caller on the page and every
 * other tab of this browser sees a change at once.
 */
export function useAppearanceSettings() {
  const [settings, setSettings] = useState(readSettings);

  useEffect(() => {
    const onChange = (event: Event) => {
      if (event instanceof StorageEvent) {
        if (event.key === null || event.key === APPEARANCE_STORAGE_KEY) {
          setSettings(readSettings());
        }
      } else {
        setSettings((event as CustomEvent<AppearanceSettings>).detail);
      }
    };
    window.addEventListener("storage", onChange);
    window.addEventListener(APPEARANCE_CHANGE_EVENT, onChange);
    return () => {
      window.removeEventListener("storage", onChange);
      window.removeEventListener(APPEARANCE_CHANGE_EVENT, onChange);
    };
  }, []);

  const updateSettings = useCallback((next: AppearanceSettings) => {
    const resolved = normalizeAppearanceSettings(next);
    persistAppearance(window.localStorage, resolved);
    setSettings(resolved);
    window.dispatchEvent(
      new CustomEvent(APPEARANCE_CHANGE_EVENT, { detail: resolved }),
    );
  }, []);

  return { settings, updateSettings };
}
