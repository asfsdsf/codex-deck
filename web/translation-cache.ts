/**
 * In-memory cache for translated text. Entries survive component unmounts
 * (message paging unmounts MessageBlocks) but are never persisted to
 * cookies/storage, so a page refresh or a new tab loses all translations.
 */

const MAX_CACHE_ENTRIES = 200;
const MAX_CACHE_WEIGHT = 4 * 1024 * 1024;

const translationCache = new Map<string, string>();
let cachedWeight = 0;

function entryWeight(key: string, translated: string): number {
  return key.length + translated.length;
}

function cacheKey(
  sourceText: string,
  inputLang: string,
  outputLang: string,
): string {
  return `${inputLang}→${outputLang}:${sourceText}`;
}

export function getCachedTranslation(
  sourceText: string,
  inputLang: string,
  outputLang: string,
): string | undefined {
  const key = cacheKey(sourceText, inputLang, outputLang);
  const translated = translationCache.get(key);
  if (translated !== undefined) {
    translationCache.delete(key);
    translationCache.set(key, translated);
  }
  return translated;
}

export function setCachedTranslation(
  sourceText: string,
  inputLang: string,
  outputLang: string,
  translated: string,
): void {
  const key = cacheKey(sourceText, inputLang, outputLang);
  const previous = translationCache.get(key);
  if (previous !== undefined) {
    cachedWeight -= entryWeight(key, previous);
    translationCache.delete(key);
  }
  translationCache.set(key, translated);
  cachedWeight += entryWeight(key, translated);
  while (
    translationCache.size > MAX_CACHE_ENTRIES ||
    cachedWeight > MAX_CACHE_WEIGHT
  ) {
    const oldest = translationCache.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    const oldestTranslation = translationCache.get(oldest);
    if (oldestTranslation !== undefined) {
      cachedWeight -= entryWeight(oldest, oldestTranslation);
    }
    translationCache.delete(oldest);
  }
}
