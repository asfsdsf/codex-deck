import { useEffect, useState } from "react";
import { getSingletonHighlighter } from "shiki";
import { useResolvedTheme } from "../../hooks/use-resolved-theme";
import type { ResolvedTheme } from "../../theme";

const HTML_ESCAPE_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPE_MAP[char] ?? char);
}

const SHIKI_THEME_DARK = "vitesse-dark";
const SHIKI_THEME_LIGHT = "github-light-high-contrast";
const SHIKI_LANGS = ["bash", "json"] as const;
type SupportedShikiLanguage = (typeof SHIKI_LANGS)[number];
type SupportedShikiTheme = typeof SHIKI_THEME_DARK | typeof SHIKI_THEME_LIGHT;

const SHIKI_THEME_BY_RESOLVED_THEME: Record<
  ResolvedTheme,
  SupportedShikiTheme
> = {
  dark: SHIKI_THEME_DARK,
  light: SHIKI_THEME_LIGHT,
};

let highlighterPromise: ReturnType<typeof getSingletonHighlighter> | null =
  null;
// The most recently used highlights, so a page left open for days does not
// keep every command and JSON block it ever showed.
const MAX_CACHED_HIGHLIGHTS = 300;
/** Skip Shiki tokenization above this length to avoid huge WASM/HTML allocations. */
const MAX_HIGHLIGHT_CHARS = 32_000;
/** Cap total cached key + HTML weight across entries. */
const MAX_CACHED_HIGHLIGHT_CHARS = 2 * 1024 * 1024;
const highlightedCodeCache = new Map<
  string,
  { promise: Promise<string>; weight: number }
>();
let cachedHighlightChars = 0;

function extractCodeInnerHtml(html: string): string {
  const match = html.match(/<code[^>]*>([\s\S]*?)<\/code>/i);
  return match?.[1] ?? html;
}

function evictOldestHighlights(): void {
  while (
    highlightedCodeCache.size > MAX_CACHED_HIGHLIGHTS ||
    cachedHighlightChars > MAX_CACHED_HIGHLIGHT_CHARS
  ) {
    const oldest = highlightedCodeCache.entries().next().value;
    if (!oldest) break;
    const [key, entry] = oldest;
    highlightedCodeCache.delete(key);
    cachedHighlightChars = Math.max(0, cachedHighlightChars - entry.weight);
  }
}

async function highlightCodeHtml(
  code: string,
  language: SupportedShikiLanguage,
  theme: SupportedShikiTheme,
): Promise<string> {
  if (!code) {
    return "";
  }
  if (code.length > MAX_HIGHLIGHT_CHARS) {
    return escapeHtml(code);
  }

  const cacheKey = `${theme}\u0000${language}\u0000${code}`;
  let cached = highlightedCodeCache.get(cacheKey);
  if (cached) {
    highlightedCodeCache.delete(cacheKey);
    highlightedCodeCache.set(cacheKey, cached);
  } else {
    const entry = {
      // Shiki HTML expands tokens roughly 5x over raw input; updated on settle.
      weight: cacheKey.length + code.length * 5,
      promise: (async () => {
        try {
          if (!highlighterPromise) {
            highlighterPromise = getSingletonHighlighter({
              themes: [SHIKI_THEME_DARK, SHIKI_THEME_LIGHT],
              langs: [...SHIKI_LANGS],
            });
          }
          const instance = await highlighterPromise;
          const html = instance.codeToHtml(code, {
            lang: language,
            theme,
          });
          return extractCodeInnerHtml(html);
        } catch {
          return escapeHtml(code);
        }
      })(),
    };
    highlightedCodeCache.set(cacheKey, entry);
    cachedHighlightChars += entry.weight;
    evictOldestHighlights();
    // Account for the actual output (including escaped fallback HTML) only
    // while this request still owns the cache entry.
    void entry.promise.then((inner) => {
      if (highlightedCodeCache.get(cacheKey) !== entry) return;
      const actualWeight = cacheKey.length + inner.length;
      cachedHighlightChars += actualWeight - entry.weight;
      entry.weight = actualWeight;
      evictOldestHighlights();
    });
    cached = entry;
  }

  return cached.promise;
}

export function useHighlightedCode(
  code: string,
  language: SupportedShikiLanguage,
): string {
  const resolvedTheme = useResolvedTheme();
  const shikiTheme = SHIKI_THEME_BY_RESOLVED_THEME[resolvedTheme];
  const [highlightedHtml, setHighlightedHtml] = useState(() =>
    escapeHtml(code),
  );

  useEffect(() => {
    let cancelled = false;
    setHighlightedHtml(escapeHtml(code));

    void highlightCodeHtml(code, language, shikiTheme).then((html) => {
      if (!cancelled) {
        setHighlightedHtml(html);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [code, language, shikiTheme]);

  return highlightedHtml;
}

export function useHighlightedShellCommand(command: string): string {
  return useHighlightedCode(command, "bash");
}

export function useHighlightedJsonCode(code: string): string {
  return useHighlightedCode(code, "json");
}
