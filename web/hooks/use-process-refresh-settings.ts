import { useEffect, useState } from "react";
import {
  parseProcessRefreshSettings,
  PROCESS_REFRESH_STORAGE_KEY,
  type ProcessRefreshSettings,
} from "../process-refresh-settings";

const CHANGE_EVENT = "codex-deck:process-refresh-changed";

export function readProcessRefreshSettings(): ProcessRefreshSettings {
  if (typeof window === "undefined") return parseProcessRefreshSettings(null);
  try {
    return parseProcessRefreshSettings(
      localStorage.getItem(PROCESS_REFRESH_STORAGE_KEY),
    );
  } catch {
    return parseProcessRefreshSettings(null);
  }
}

export function updateProcessRefreshSettings(next: ProcessRefreshSettings) {
  const resolved = parseProcessRefreshSettings(JSON.stringify(next));
  try {
    localStorage.setItem(PROCESS_REFRESH_STORAGE_KEY, JSON.stringify(resolved));
  } catch {
    // Keep preferences usable for this page when storage is unavailable.
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: resolved }));
}

export function useProcessRefreshSettings() {
  const [settings, setSettings] = useState(readProcessRefreshSettings);

  useEffect(() => {
    const onChange = (event: Event) => {
      if (event instanceof StorageEvent) {
        if (event.key === null || event.key === PROCESS_REFRESH_STORAGE_KEY) {
          setSettings(readProcessRefreshSettings());
        }
      } else {
        setSettings((event as CustomEvent<ProcessRefreshSettings>).detail);
      }
    };
    window.addEventListener("storage", onChange);
    window.addEventListener(CHANGE_EVENT, onChange);
    return () => {
      window.removeEventListener("storage", onChange);
      window.removeEventListener(CHANGE_EVENT, onChange);
    };
  }, []);

  return { settings, updateSettings: updateProcessRefreshSettings };
}
