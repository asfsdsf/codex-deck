const WHITESPACE = /\s/u;

// Checking the common case without a prefix avoids scanning and slicing the
// word on both sides of the caret on every keystroke in a long draft.
export function currentPrefixedToken(
  text: string,
  cursor: number,
  prefix: "@" | "$",
  allowEmptyBeforeSpace: boolean,
): { query: string; start: number; end: number } | null {
  if (!text.includes(prefix)) return null;
  const position = Math.max(0, Math.min(cursor, text.length));
  let start = position;
  while (start > 0 && !WHITESPACE.test(text[start - 1])) start--;
  let end = position;
  while (end < text.length && !WHITESPACE.test(text[end])) end++;

  if (position < text.length && end === position) {
    // At whitespace, prefer the following mention over the preceding one.
    let right = position;
    while (right < text.length && WHITESPACE.test(text[right])) right++;
    if (text[right] === prefix) {
      start = right;
      end = right + 1;
      while (end < text.length && !WHITESPACE.test(text[end])) end++;
    } else if (end === start + 1 && !allowEmptyBeforeSpace) {
      return null;
    }
  }
  if (text[start] !== prefix) return null;
  return { query: text.slice(start + 1, end), start, end };
}
