import { useEffect, useRef, useState } from "react";
import type {
  CodexHomeConfigFileResponse,
  CodexHomeConfigWriteResponse,
} from "@codex-deck/api";
import { applyCodexHomeConfig, getCodexHomeConfig } from "../api";
import {
  readCodexHomeConfigForm,
  updateCodexHomeConfigContent,
  type EditableCodexHomeConfig,
} from "../codex-deck-config";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Edits an additional Codex home's own `codex-deck/config.toml`: only its
 * `translation_command` and `[proxy]`, keeping the rest of the file.
 * `homeId` is null when the selected home has no settings of its own.
 */
export function useCodexHomeConfigEditor({
  open,
  homeId,
  onApplied,
}: {
  open: boolean;
  homeId: string | null;
  onApplied: (response: CodexHomeConfigWriteResponse) => void;
}) {
  const [file, setFile] = useState<CodexHomeConfigFileResponse | null>(null);
  const [settings, setSettings] = useState<EditableCodexHomeConfig | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CodexHomeConfigWriteResponse | null>(
    null,
  );
  const [reloadCount, setReloadCount] = useState(0);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const savedSettings = file ? readCodexHomeConfigForm(file.content) : null;
  const isDirty =
    !!settings &&
    !!savedSettings &&
    JSON.stringify(settings) !== JSON.stringify(savedSettings);
  // Reopening the modal keeps a draft for the same home, like Main settings.
  const keepDraftRef = useRef(false);
  keepDraftRef.current = isDirty && file?.homeId === homeId;

  useEffect(() => {
    if (!open || !homeId) {
      if (!homeId) {
        setFile(null);
        setSettings(null);
        setError(null);
        setResult(null);
      }
      return;
    }
    if (keepDraftRef.current) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setResult(null);
    getCodexHomeConfig(homeId).then(
      (next) => {
        if (cancelled) return;
        setFile(next);
        setSettings(readCodexHomeConfigForm(next.content));
        setLoading(false);
      },
      (loadError: unknown) => {
        if (cancelled) return;
        setFile(null);
        setSettings(null);
        setError(errorMessage(loadError));
        setLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [open, homeId, reloadCount]);

  const apply = async () => {
    if (!open || loading || saving || !file || !settings || !isDirty) return;
    setSaving(true);
    setError(null);
    setResult(null);
    try {
      const response = await applyCodexHomeConfig(file.homeId, {
        content: updateCodexHomeConfigContent(file.content, settings),
        revision: file.revision,
      });
      if (!mounted.current) return;
      setFile(response);
      setSettings(readCodexHomeConfigForm(response.content));
      setResult(response);
      onApplied(response);
    } catch (saveError) {
      if (mounted.current) setError(errorMessage(saveError));
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  const discard = () => {
    if (saving || !file) return;
    setSettings(readCodexHomeConfigForm(file.content));
    setError(null);
  };

  return {
    file,
    settings,
    loading,
    saving,
    error,
    result,
    isDirty,
    apply,
    discard,
    reload: () => {
      discard();
      setReloadCount((count) => count + 1);
    },
    setSettings: (next: EditableCodexHomeConfig) => {
      setSettings(next);
      setError(null);
      setResult(null);
    },
  };
}
