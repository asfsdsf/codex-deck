/**
 * Turns an HTML file into the `srcdoc` of a sandboxed preview frame:
 * relative stylesheets, scripts and images are inlined (a srcdoc frame
 * resolves relative URLs against Codex Deck's address, not the file's), a
 * CSP blocks requests from scripts, and a small script hands link clicks to
 * the Files pane.
 */

/** `postMessage` tag of the frame's link clicks. */
export const HTML_PREVIEW_MESSAGE = "codex-deck.html-preview/open";

/**
 * Pages may load scripts, styles, images and fonts from anywhere, but not
 * send requests from scripts (fetch, XHR, WebSocket, beacons) or submit
 * forms: the frame must not be able to call Codex Deck's API, which accepts
 * requests from any origin.
 */
export const HTML_PREVIEW_CSP = [
  "default-src * data: blob: 'unsafe-inline' 'unsafe-eval'",
  "connect-src 'none'",
  "form-action 'none'",
].join("; ");

/** Assets of one page: more are left as they are. */
export const HTML_PREVIEW_MAX_ASSETS = 200;

/** Reads files the page refers to, by href relative to the page. */
export interface HtmlPreviewReader {
  readText(href: string): Promise<string | null>;
  readDataUrl(href: string): Promise<string | null>;
}

/** A link to a file of the workspace (not a URL, fragment or empty). */
export function isWorkspaceHref(href: string | null | undefined): boolean {
  const value = href?.trim() ?? "";
  return value !== "" && !/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(value);
}

/**
 * `href` (relative to the file `base`) as a link relative to the page. Both
 * are relative to the page; "/" starts at the workspace root.
 */
export function joinHref(base: string, href: string): string {
  const value = href.trim();
  if (!isWorkspaceHref(value) || value.startsWith("/")) return value;
  const parts = base.split(/[?#]/)[0].split("/").slice(0, -1);
  for (const part of value.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      const last = parts.at(-1);
      if (last === undefined || last === "..") parts.push("..");
      else if (!(parts.length === 1 && last === "")) parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join("/") || ".";
}

const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]*))\s*\)/gi;

/** Replace each `url(...)` that `resolve` maps to a value (once per URL). */
export async function rewriteCssUrls(
  css: string,
  resolve: (url: string) => Promise<string | null> | string | null,
): Promise<string> {
  const urls = new Set<string>();
  for (const match of css.matchAll(CSS_URL))
    urls.add(match[1] ?? match[2] ?? match[3] ?? "");
  const replacements = new Map<string, string>();
  await Promise.all(
    [...urls].map(async (url) => {
      const next = url ? await resolve(url) : null;
      if (next) replacements.set(url, next);
    }),
  );
  if (!replacements.size) return css;
  return css.replace(CSS_URL, (whole, double, single, bare) => {
    const next = replacements.get(double ?? single ?? bare ?? "");
    return next
      ? `url("${next.replace(/["\\\n]/g, encodeURIComponent)}")`
      : whole;
  });
}

/** A `data:` URL holding UTF-8 text. */
export function textDataUrl(mediaType: string, text: string): string {
  return `data:${mediaType};charset=utf-8,${encodeURIComponent(text)}`;
}

function srcsetHasWorkspaceHref(srcset: string): boolean {
  return srcset
    .split(",")
    .some((candidate) => isWorkspaceHref(candidate.trim().split(/\s+/)[0]));
}

/** Run `tasks` with at most `limit` at a time. */
async function runLimited(
  tasks: Array<() => Promise<void>>,
  limit: number,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const task = tasks[next++];
      await task().catch(() => {});
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, tasks.length) }, worker),
  );
}

/**
 * Inline the page's relative stylesheets, scripts and images as `data:`
 * URLs (needs `DOMParser`). Returns `html` itself when nothing was inlined.
 */
export async function inlineHtmlAssets(
  html: string,
  reader: HtmlPreviewReader,
): Promise<string> {
  if (typeof DOMParser === "undefined") return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const tasks: Array<() => Promise<void>> = [];
  let changed = false;
  const set = (element: Element, name: string, value: string | null) => {
    if (value === null) return;
    element.setAttribute(name, value);
    changed = true;
  };
  const image = (base: string) => (url: string) =>
    isWorkspaceHref(url) ? reader.readDataUrl(joinHref(base, url)) : null;

  for (const link of Array.from(doc.querySelectorAll("link[href]"))) {
    const href = link.getAttribute("href") ?? "";
    if (!isWorkspaceHref(href)) continue;
    const rel = (link.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
    if (rel.includes("stylesheet"))
      tasks.push(async () => {
        const css = await reader.readText(href);
        if (css === null) return;
        const rewritten = await rewriteCssUrls(css, image(href));
        set(link, "href", textDataUrl("text/css", rewritten));
      });
    else if (rel.includes("icon"))
      tasks.push(async () => set(link, "href", await reader.readDataUrl(href)));
  }
  for (const script of Array.from(doc.querySelectorAll("script[src]"))) {
    const src = script.getAttribute("src") ?? "";
    if (!isWorkspaceHref(src)) continue;
    tasks.push(async () => {
      const text = await reader.readText(src);
      if (text !== null)
        set(script, "src", textDataUrl("text/javascript", text));
    });
  }
  const mediaAttributes: Array<[string, string]> = [
    ["img[src]", "src"],
    ["input[type=image][src]", "src"],
    ["video[poster]", "poster"],
  ];
  for (const [selector, attribute] of mediaAttributes)
    for (const element of Array.from(doc.querySelectorAll(selector))) {
      const value = element.getAttribute(attribute) ?? "";
      if (!isWorkspaceHref(value)) continue;
      tasks.push(async () =>
        set(element, attribute, await reader.readDataUrl(value)),
      );
    }
  // A relative srcset would win over the inlined src and fail to load.
  for (const element of Array.from(doc.querySelectorAll("img[srcset]"))) {
    if (!srcsetHasWorkspaceHref(element.getAttribute("srcset") ?? "")) continue;
    element.removeAttribute("srcset");
    changed = true;
  }
  for (const element of Array.from(
    doc.querySelectorAll("picture source[srcset]"),
  )) {
    if (!srcsetHasWorkspaceHref(element.getAttribute("srcset") ?? "")) continue;
    element.remove();
    changed = true;
  }
  for (const style of Array.from(doc.querySelectorAll("style")))
    tasks.push(async () => {
      const css = style.textContent ?? "";
      const rewritten = await rewriteCssUrls(css, image(""));
      if (rewritten === css) return;
      style.textContent = rewritten;
      changed = true;
    });
  for (const element of Array.from(doc.querySelectorAll("[style*='url(']")))
    tasks.push(async () => {
      const css = element.getAttribute("style") ?? "";
      const rewritten = await rewriteCssUrls(css, image(""));
      if (rewritten !== css) set(element, "style", rewritten);
    });

  await runLimited(tasks.slice(0, HTML_PREVIEW_MAX_ASSETS), 6);
  if (!changed) return html;
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0].trim() ?? "";
  return `${doctype}${doc.documentElement.outerHTML}`;
}

/**
 * Runs in the frame before the page's own scripts. In-page anchors scroll
 * the frame; other links go to the Files pane (workspace files) or a new tab.
 */
const LINK_SCRIPT = `(() => {
  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    const link = event.target instanceof Element ? event.target.closest("a[href], area[href]") : null;
    const href = link ? (link.getAttribute("href") || "").trim() : "";
    if (!href || /^javascript:/i.test(href)) return;
    event.preventDefault();
    if (href.startsWith("#")) {
      if (href === "#" || href === "#top") window.scrollTo(0, 0);
      else location.hash = href;
      return;
    }
    parent.postMessage({ type: ${JSON.stringify(HTML_PREVIEW_MESSAGE)}, href }, "*");
  });
})();`;

/**
 * The frame's document: `html` with the CSP and the link script first (after
 * the doctype, which keeps standards mode).
 */
export function buildHtmlPreviewDocument(html: string): string {
  const head =
    `<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP.replace(/"/g, "&quot;")}">` +
    `<script>${LINK_SCRIPT}</script>`;
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  return doctype
    ? `${doctype[0]}${head}${html.slice(doctype[0].length)}`
    : `${head}${html}`;
}
