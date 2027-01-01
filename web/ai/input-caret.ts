import type { AiInputTarget } from "../../plugin-sdk";

type Field = AiInputTarget["element"];

/** Native controls expose selection offsets but no caret rectangle. Lay out
 * the full value so the rest of the current word can affect line wrapping. */
function caretRect(field: Field) {
  const css = getComputedStyle(field);
  const mirror = document.createElement("div");
  mirror.style.cssText =
    "position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;box-sizing:border-box;overflow:hidden";
  for (const property of [
    "font-family",
    "font-size",
    "font-weight",
    "font-style",
    "font-stretch",
    "font-variant",
    "font-feature-settings",
    "line-height",
    "letter-spacing",
    "word-spacing",
    "tab-size",
    "text-indent",
    "text-transform",
    "text-align",
    "direction",
    "word-break",
    "overflow-wrap",
    "padding",
  ]) {
    mirror.style.setProperty(property, css.getPropertyValue(property));
  }
  mirror.style.width = field.clientWidth + "px";
  mirror.style.whiteSpace =
    field instanceof HTMLInputElement ? "pre" : css.whiteSpace;

  const offset =
    (field.selectionDirection === "backward"
      ? field.selectionStart
      : field.selectionEnd) ?? 0;
  const value = field.value;
  const text = document.createTextNode(value);
  mirror.append(text);
  document.body.append(mirror);
  try {
    const rtl = css.direction === "rtl";
    const range = document.createRange();
    const atStart = !offset || value[offset - 1] === "\n";
    const atEnd = offset === value.length || value[offset] === "\n";
    // Keep words intact around the caret. A marker after a trailing space
    // can also force a line break that the native textarea doesn't have.
    if (!atStart && (!atEnd || /[ \t]/.test(value[offset - 1]))) {
      range.setStart(text, offset);
      range.collapse(true);
      const rects = range.getClientRects();
      const rect = rects[rects.length - 1];
      if (!rect) return;
      const left = parseFloat(css.paddingLeft);
      const right = field.clientWidth - parseFloat(css.paddingRight);
      if (rects[0].bottom <= rect.top) {
        // At a soft wrap the same offset also ends the previous line.
        rect.x = rtl ? right : left;
        return rect;
      }
      if (Math.abs(rects[0].left - rect.left) < 1) {
        // A pre-wrap line can have hanging spaces beyond its visible end.
        if (css.whiteSpace === "pre-wrap")
          rect.x = Math.max(left, Math.min(right, rect.x));
        return rect;
      }
    }
    // Empty lines have no bounds. Line edges and changes in text direction
    // can put the same offset on opposite sides of a word. Measure a zero-
    // width mark in the control's base direction, only in the mirror.
    text.insertData(offset, rtl ? "\u200f" : "\u200e");
    range.setStart(text, offset);
    range.setEnd(text, offset + 1);
    return range.getBoundingClientRect();
  } finally {
    mirror.remove();
  }
}

/** The control and its button share an offset parent, so scrolling a pane or
 * moving a dialog moves them together. Only scrolling inside the field needs
 * to be subtracted from the measured text position. */
export function followInputCaret(field: Field, button: HTMLButtonElement) {
  let frame = 0;
  function place() {
    frame = 0;
    // A single-line input can reset scrollLeft on blur. Keep the last
    // position while tabbing to the button or opening the assistant.
    if (document.activeElement !== field && button.style.left) return;
    const rect = caretRect(field);
    if (!rect) return;
    const x = rect.left - field.scrollLeft;
    const y = rect.top - field.scrollTop;
    const visible =
      y + rect.height > 0 &&
      y < field.clientHeight &&
      x >= -1 &&
      x <= field.clientWidth + 1;
    button.toggleAttribute("data-caret-hidden", !visible);
    if (!visible) return;
    const box = field.getBoundingClientRect();
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft ?? 0;
    const right = left + (viewport?.width ?? window.innerWidth);
    const half = button.offsetWidth / 2 + 2;
    const center = box.left + field.clientLeft + x;
    const above = field.clientTop + y - button.offsetHeight - 3;
    const top =
      box.top + above >= (viewport?.offsetTop ?? 0)
        ? above
        : field.clientTop + y + rect.height + 3;
    button.style.left =
      field.offsetLeft +
      Math.max(left + half, Math.min(center, right - half)) -
      box.left +
      "px";
    button.style.top = field.offsetTop + top + "px";
  }
  function schedule() {
    if (
      !frame &&
      (document.activeElement === field ||
        (document.activeElement === button && !button.style.left))
    )
      frame = requestAnimationFrame(place);
  }
  const controller = new AbortController();
  const { signal } = controller;
  for (const event of ["focus", "input", "select", "keyup", "click", "scroll"])
    field.addEventListener(event, schedule, { signal });
  // Track dragging and touch selection handles, including browsers that
  // dispatch selectionchange only on the document.
  document.addEventListener("selectionchange", schedule, { signal });
  button.addEventListener("focus", schedule, { signal });
  window.visualViewport?.addEventListener("resize", schedule, { signal });
  window.visualViewport?.addEventListener("scroll", schedule, { signal });
  const resize = new ResizeObserver(schedule);
  resize.observe(field);
  if (field.parentElement) resize.observe(field.parentElement);
  schedule();
  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    controller.abort();
  };
}
