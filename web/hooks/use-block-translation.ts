import { useRef, useState } from "react";
import { translateText } from "../api";
import {
  getCachedTranslation,
  setCachedTranslation,
} from "../translation-cache";

export type BlockTranslationStatus = "idle" | "loading" | "ready" | "error";

export interface BlockTranslationState {
  status: BlockTranslationStatus;
  /** Accumulated output while loading, or the completed cached translation. */
  translated: string | null;
  error: string | null;
  /** Whether the translated text (vs. the original) is currently shown. */
  showing: boolean;
  toggle: () => void;
}

interface TranslationSource {
  sourceText: string | null;
  inputLang: string;
  outputLang: string;
}

function sameSource(a: TranslationSource, b: TranslationSource): boolean {
  return (
    a.sourceText === b.sourceText &&
    a.inputLang === b.inputLang &&
    a.outputLang === b.outputLang
  );
}

interface TranslationState extends Omit<BlockTranslationState, "toggle"> {
  source: TranslationSource;
  request: object;
}

/** Translation state stays tied to its source even when live messages change. */
export function useBlockTranslation(
  sourceText: string | null,
  inputLang: string,
  outputLang: string,
): BlockTranslationState {
  // Every visible block has this hook. Share its text with the renderer
  // instead of keeping a serialized copy for each render.
  const source = { sourceText, inputLang, outputLang };
  const currentSource = useRef(source);
  currentSource.current = source;
  const [state, setState] = useState<TranslationState | null>(null);
  const cached = sourceText
    ? getCachedTranslation(sourceText, inputLang, outputLang)
    : undefined;
  const current =
    state && sameSource(state.source, source)
      ? state
      : {
          source,
          request: {},
          status: cached !== undefined ? ("ready" as const) : ("idle" as const),
          translated: cached ?? null,
          error: null,
          showing: false,
        };

  const toggle = () => {
    if (!sourceText || current.status === "loading") return;
    if (current.status === "ready") {
      setState({ ...current, showing: !current.showing });
      return;
    }
    const pending: TranslationState = {
      source,
      request: {},
      status: "loading",
      translated: null,
      error: null,
      showing: false,
    };
    setState(pending);
    const update = (changes: Partial<TranslationState>) => {
      setState((latest) =>
        sameSource(currentSource.current, source) &&
        latest?.request === pending.request
          ? { ...latest, ...changes }
          : latest,
      );
    };
    void translateText({ text: sourceText, inputLang, outputLang }, (text) => {
      update({ translated: text, showing: true });
    })
      .then(({ translatedText }) => {
        if (!translatedText.trim()) throw new Error("Translation is empty.");
        setCachedTranslation(sourceText, inputLang, outputLang, translatedText);
        update({ translated: translatedText, status: "ready", showing: true });
      })
      .catch((error: unknown) => {
        update({
          status: "error",
          translated: null,
          showing: false,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  };

  return { ...current, toggle };
}
