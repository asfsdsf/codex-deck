import { useEffect, useState } from "react";
import type { ContentBlock } from "@codex-deck/api";
import { isConversationMediaRef } from "../../api/conversation-media-refs";
import { generatedImageDataUrl } from "../../api/generated-images";
import { getGeneratedImage } from "../api";
import { useConversationMediaSrc } from "../conversation-media";
import { useConversationHome } from "./conversation-canvas";

export function GeneratedImage({
  block,
  sessionId,
}: {
  block: ContentBlock;
  sessionId?: string;
}) {
  const image = block.generatedImage!;
  const homeId = useConversationHome();
  // A large result comes by address and loads while the card shows.
  const ref = isConversationMediaRef(image.result) ? image.result : null;
  const loaded = useConversationMediaSrc(ref ?? "");
  const inline = ref ? null : generatedImageDataUrl(image.result);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setPreview(null);
    setError(null);
    if (inline || ref || !sessionId || !block.id || !image.savedPath) return;
    const controller = new AbortController();
    getGeneratedImage(sessionId, block.id, homeId, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setPreview(result.dataUrl);
      },
      (reason) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error ? reason.message : "Image unavailable",
          );
      },
    );
    return () => controller.abort();
  }, [inline, ref, sessionId, block.id, image.savedPath, homeId]);
  const source = ref ? loaded.src : (inline ?? preview);
  const [imageLink, setImageLink] = useState<{
    source: string;
    url: string;
  } | null>(null);
  useEffect(() => {
    setImageLink(null);
    // Addressed media already has a home-scoped URL or a shared remote
    // blob. Let the lazy image load it once and reuse it for the link.
    if (!source || ref) return;
    const controller = new AbortController();
    let url: string | undefined;
    // Browsers block top-level data: navigation. A local blob URL supports
    // opening the preview, including context-menu and mobile interactions.
    void fetch(source, { signal: controller.signal })
      .then((response) => response.blob())
      .then((blob) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setImageLink({ source, url });
      })
      .catch(() => {});
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [source, ref]);
  const href = ref
    ? (loaded.src ?? undefined)
    : imageLink?.source === source
      ? imageLink.url
      : undefined;
  return (
    <figure className="min-w-0 overflow-hidden rounded-lg border border-zinc-700 bg-zinc-900">
      <figcaption className="space-y-1 p-3 text-sm text-zinc-200">
        <div className="font-medium">
          Generated image · {image.status.replace(/_/g, " ")}
        </div>
        {image.prompt && (
          <p className="whitespace-pre-wrap break-words">{image.prompt}</p>
        )}
        {image.failure && (
          <p role="alert" className="break-words text-red-400">
            {image.failure}
          </p>
        )}
      </figcaption>
      {source ? (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          aria-label="Open generated image"
          aria-disabled={!href}
        >
          <img
            src={source}
            alt={image.prompt || "Generated image"}
            loading="lazy"
            className="max-h-[640px] max-w-full object-contain"
          />
        </a>
      ) : (
        <p className="px-3 pb-3 text-xs text-zinc-400">
          {(ref ? (loaded.error ?? "Loading image…") : null) ??
            error ??
            (image.savedPath && sessionId
              ? "Loading image…"
              : image.fileId
                ? "Preview unavailable for this stored attachment."
                : "Waiting for image result…")}
        </p>
      )}
    </figure>
  );
}
