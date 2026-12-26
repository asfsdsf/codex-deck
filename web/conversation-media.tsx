import {
  useEffect,
  useState,
  type AudioHTMLAttributes,
  type ImgHTMLAttributes,
} from "react";
import { isConversationMediaRef } from "../api/conversation-media-refs";
import { getConversationMediaDataUrl, isRemoteTransportEnabled } from "./api";
import {
  addCodexHomeToApiUrl,
  getActiveCodexHomeId,
  pinCodexHomeToApiUrl,
} from "./codex-home-scope";
import { useConversationHome } from "./components/conversation-canvas";

/** How long a remote item no one shows stays loaded (reopening a card). */
const REMOTE_KEEP_MS = 60_000;

interface RemoteMedia {
  url: Promise<string>;
  users: number;
  objectUrl: string | null;
  timer: ReturnType<typeof setTimeout> | null;
}

const remoteMedia = new Map<string, RemoteMedia>();

/**
 * A remote item as a blob URL, loaded (as a data URL, through the relay) once
 * while shown and shared by everyone showing it. The bytes live in the
 * browser's blob store, not in the page's memory.
 */
export function acquireRemoteMedia(
  key: string,
  load: () => Promise<string>,
): {
  url: Promise<string>;
  release: () => void;
} {
  let entry = remoteMedia.get(key);
  if (!entry) {
    const created: RemoteMedia = {
      url: load()
        .then((dataUrl) => fetch(dataUrl))
        .then((response) => response.blob())
        .then((blob) => {
          created.objectUrl = URL.createObjectURL(blob);
          // The last viewer may have left and its keep timer fired while
          // the relay was still loading the item.
          if (remoteMedia.get(key) !== created)
            URL.revokeObjectURL(created.objectUrl);
          return created.objectUrl;
        }),
      users: 0,
      objectUrl: null,
      timer: null,
    };
    // A failed load is not kept: the next viewer tries again.
    created.url.catch(() => {
      if (remoteMedia.get(key) === created) remoteMedia.delete(key);
    });
    entry = created;
    remoteMedia.set(key, entry);
  }
  const current = entry;
  current.users += 1;
  if (current.timer) {
    clearTimeout(current.timer);
    current.timer = null;
  }
  let released = false;
  return {
    url: current.url,
    release: () => {
      if (released) return;
      released = true;
      current.users -= 1;
      if (current.users > 0) return;
      current.timer = setTimeout(() => {
        if (current.users > 0) return;
        if (remoteMedia.get(key) === current) remoteMedia.delete(key);
        if (current.objectUrl) URL.revokeObjectURL(current.objectUrl);
      }, REMOTE_KEEP_MS);
    },
  };
}

/**
 * What to show for a message's image or audio source. Inline data and plain
 * URLs pass through. An address the server sent (large media go by address,
 * so the page holds no session's images) loads only while shown: locally as
 * the browser's own request, remotely through the relay into a blob URL.
 */
export function useConversationMediaSrc(rawSource: string): {
  src: string | null;
  error: string | null;
} {
  const isRef = isConversationMediaRef(rawSource);
  const homeId = useConversationHome();
  const source = isRef ? pinCodexHomeToApiUrl(rawSource, homeId) : rawSource;
  const remote = isRef && isRemoteTransportEnabled();
  const [loaded, setLoaded] = useState<{
    source: string;
    src: string | null;
    error: string | null;
  } | null>(null);
  useEffect(() => {
    if (!remote) return;
    let cancelled = false;
    const { url, release } = acquireRemoteMedia(
      `${homeId ?? getActiveCodexHomeId()}\n${source}`,
      () => getConversationMediaDataUrl(source),
    );
    url.then(
      (src) => {
        if (!cancelled) setLoaded({ source, src, error: null });
      },
      (reason) => {
        if (!cancelled)
          setLoaded({
            source,
            src: null,
            error:
              reason instanceof Error ? reason.message : "Media unavailable",
          });
      },
    );
    return () => {
      cancelled = true;
      release();
    };
  }, [remote, source, homeId]);
  if (!isRef) return { src: source, error: null };
  if (!remote) return { src: addCodexHomeToApiUrl(source), error: null };
  return loaded?.source === source
    ? { src: loaded.src, error: loaded.error }
    : { src: null, error: null };
}

/** A message image whose source may be an address loaded when shown. */
export function ConversationImage({
  src,
  className,
  ...rest
}: Omit<ImgHTMLAttributes<HTMLImageElement>, "src"> & { src: string }) {
  const media = useConversationMediaSrc(src);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [media.src]);
  if (media.src && !failed)
    return (
      <img
        {...rest}
        src={media.src}
        className={className}
        onError={() => setFailed(true)}
      />
    );
  return (
    <p className="px-3 py-2 text-xs text-zinc-400">
      {media.error || failed ? "Image unavailable" : "Loading image…"}
    </p>
  );
}

/** A message's audio whose source may be an address loaded when shown. */
export function ConversationAudio({
  src,
  ...rest
}: Omit<AudioHTMLAttributes<HTMLAudioElement>, "src"> & { src: string }) {
  const media = useConversationMediaSrc(src);
  if (media.src) return <audio {...rest} src={media.src} />;
  return (
    <p className="px-1 py-1 text-xs text-zinc-400">
      {media.error ? "Audio unavailable" : "Loading audio…"}
    </p>
  );
}
