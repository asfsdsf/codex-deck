import { useEffect, useRef, useState } from "react";
import type { FileViewerProps } from "../../plugin-sdk";
import EmptyState from "../right-pane/empty-state";
import {
  buildHtmlPreviewDocument,
  HTML_PREVIEW_MESSAGE,
  inlineHtmlAssets,
  type HtmlPreviewReader,
} from "./document";

/** Reads each file once per render of the page. */
function cachedReader(
  readText: FileViewerProps["readText"],
  readDataUrl: FileViewerProps["readDataUrl"],
): HtmlPreviewReader {
  const texts = new Map<string, Promise<string | null>>();
  const dataUrls = new Map<string, Promise<string | null>>();
  const once = (
    cache: Map<string, Promise<string | null>>,
    href: string,
    read: (href: string) => Promise<string | null>,
  ) => {
    let value = cache.get(href);
    if (!value) {
      value = read(href).catch(() => null);
      cache.set(href, value);
    }
    return value;
  };
  return {
    readText: (href) => once(texts, href, readText),
    readDataUrl: (href) => once(dataUrls, href, readDataUrl),
  };
}

/** Opens a link of the page: workspace files in the Files pane, URLs in a tab. */
function openHref(href: string, openFile: (href: string) => boolean): void {
  if (openFile(href)) return;
  const url = href.startsWith("//") ? `https:${href}` : href;
  if (/^(?:https?:|mailto:)/i.test(url))
    window.open(url, "_blank", "noopener,noreferrer");
}

/**
 * An HTML file rendered in a sandboxed frame: scripts run in an opaque
 * origin (no access to Codex Deck's page, storage or API).
 */
export default function HtmlPreview(props: FileViewerProps) {
  const { path, content, readText, readDataUrl } = props;
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const openFileRef = useRef(props.openFile);
  openFileRef.current = props.openFile;
  const [page, setPage] = useState<{ path: string; html: string } | null>(null);

  useEffect(() => {
    let current = true;
    void inlineHtmlAssets(content, cachedReader(readText, readDataUrl))
      .catch(() => content)
      .then((html) => {
        if (current) setPage({ path, html: buildHtmlPreviewDocument(html) });
      });
    return () => {
      current = false;
    };
  }, [path, content, readText, readDataUrl]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      const data = event.data as { type?: unknown; href?: unknown } | null;
      if (data?.type !== HTML_PREVIEW_MESSAGE || typeof data.href !== "string")
        return;
      openHref(data.href, openFileRef.current);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  if (!page || page.path !== path)
    return <EmptyState text="Rendering preview…" />;
  return (
    <iframe
      ref={frameRef}
      title={`Preview of ${path}`}
      srcDoc={page.html}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      className="block h-full w-full border-0"
      // A page without a background shows white, as in a browser tab.
      style={{ background: "#fff" }}
    />
  );
}
