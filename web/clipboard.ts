function copyWithTextarea(text: string): boolean {
  if (typeof document === "undefined" || !document.body) return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "-9999px";
  const active =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  document.body.appendChild(textarea);
  textarea.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  }
  document.body.removeChild(textarea);
  active?.focus({ preventScroll: true });
  return copied;
}

/**
 * Copy text. The Clipboard API is missing on pages served over plain HTTP
 * (another machine's address) and can refuse a write (no permission, an
 * embedded page); a hidden textarea and `copy` command cover both.
 */
export async function copyTextToClipboard(text: string): Promise<void> {
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === "function"
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch (error) {
      if (copyWithTextarea(text)) return;
      throw error;
    }
  }
  if (!copyWithTextarea(text)) throw new Error("Failed to copy text.");
}
