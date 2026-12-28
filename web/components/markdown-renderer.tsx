import {
  createContext,
  memo,
  useContext,
  useEffect,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import Markdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { getSessionFileContent } from "../api";
import {
  isAbsoluteFilePath,
  resolveMessageFileLinkTargetFromHref,
  resolveMessageImagePath,
} from "../path-utils";
import { DeckRenderer } from "../plugin-host/renderer";
import { useConversationHome } from "./conversation-canvas";
import { CopyButton } from "./tool-renderers";

interface MarkdownRendererProps {
  content: string;
  className?: string;
  onFilePathLinkClick?: (href: string) => boolean;
}

function protectCodeRegions(content: string): {
  masked: string;
  restore: (content: string) => string;
} {
  const protectedValues: string[] = [];
  let masked = "";
  let position = 0;

  const mask = (value: string): string => {
    const index = protectedValues.length;
    protectedValues.push(value);
    return `\u0000${index}\u0000`;
  };

  while (position < content.length) {
    const lineEnd = content.indexOf("\n", position);
    const isFinalLine = lineEnd === -1;
    const lineEndAt = isFinalLine ? content.length : lineEnd;
    const line = content.slice(position, lineEndAt);
    const trailingNewline = isFinalLine ? "" : "\n";
    const fence = line.match(/^\s{0,3}(`{3,}|~{3,})/);

    if (fence) {
      const fenceMarker = fence[1][0];
      let block = line;
      let nextPosition = lineEndAt + 1;
      let closed = false;

      while (nextPosition <= content.length) {
        const nextLineEnd = content.indexOf("\n", nextPosition);
        const isFinalBlockLine = nextLineEnd === -1;
        const nextLineEndAt = isFinalBlockLine ? content.length : nextLineEnd;
        const nextLine = content.slice(nextPosition, nextLineEndAt);
        block += `\n${nextLine}`;

        if (new RegExp(`^\\s{0,3}${fenceMarker}{3,}\\s*$`).test(nextLine)) {
          position = isFinalBlockLine ? content.length : nextLineEndAt;
          closed = true;
          break;
        }

        if (isFinalBlockLine) {
          position = content.length;
          break;
        }
        nextPosition = nextLineEndAt + 1;
      }

      if (!closed) {
        position = content.length;
      }
      masked += mask(block);
      continue;
    }

    let maskedLine = "";
    let linePosition = 0;

    while (linePosition < line.length) {
      const openIndex = line.indexOf("`", linePosition);
      if (openIndex === -1) {
        maskedLine += line.slice(linePosition);
        break;
      }

      maskedLine += line.slice(linePosition, openIndex);
      let openLength = 1;
      while (line[openIndex + openLength] === "`") {
        openLength++;
      }

      const openingRun = "`".repeat(openLength);
      const closeIndex = line.indexOf(openingRun, openIndex + openLength);
      if (closeIndex === -1) {
        maskedLine += line.slice(openIndex);
        break;
      }

      const codeSpanEnd = closeIndex + openLength;
      maskedLine += mask(line.slice(openIndex, codeSpanEnd));
      linePosition = codeSpanEnd;
    }

    masked += maskedLine + trailingNewline;
    position = lineEndAt + 1;
  }

  return {
    masked,
    restore: (value) => {
      let restored = value;
      protectedValues.forEach((protectedValue, index) => {
        restored = restored.replaceAll(`\u0000${index}\u0000`, protectedValue);
      });
      return restored;
    },
  };
}

function normalizeLatexMath(content: string): string {
  // Ordinary text and code need no masking. Leave dollar replacements and
  // NUL placeholders to the existing masking path too.
  if (!/[\0$\\]/.test(content)) return content;
  const { masked, restore } = protectCodeRegions(content);
  const normalized = masked
    .replace(/\\\[([\s\S]*?)\\\]/g, "$$$$$1$$$$")
    .replace(/\\\(([\s\S]*?)\\\)/g, "$$$1$$");
  return restore(normalized);
}

function getFencedCodeBlock(content: string, language: string): string {
  const longestFence = Math.max(
    3,
    ...Array.from(content.matchAll(/`+/g), (match) => match[0].length + 1),
  );
  const fence = "`".repeat(longestFence);
  return `${fence}${language}\n${content}\n${fence}`;
}

const MAX_TOKENIZED_JSON_CHARS = 50_000;
const JSON_NUMBER_REGEX = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const JSON_TOKEN_REGEX =
  /"(?:\\u[\da-fA-F]{4}|\\[^u]|[^\\"])*"|true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}\[\],:]/g;

function isJsonObjectKey(content: string, offset: number): boolean {
  for (let index = offset; index < content.length; index += 1) {
    const code = content.charCodeAt(index);
    if (code === 32 || code === 9 || code === 10 || code === 13) continue;
    return code === 58; // ':'
  }
  return false;
}

function getJsonTokenClass(
  token: string,
  content: string,
  end: number,
): string {
  if (token.startsWith('"')) {
    return isJsonObjectKey(content, end) ? "text-sky-300" : "text-emerald-300";
  }

  if (JSON_NUMBER_REGEX.test(token)) {
    return "text-amber-300";
  }

  if (token === "true" || token === "false") {
    return "text-fuchsia-300";
  }

  if (token === "null") {
    return "text-zinc-500";
  }

  return "text-zinc-400";
}

function renderJsonCode(content: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let lastIndex = 0;

  for (const match of content.matchAll(JSON_TOKEN_REGEX)) {
    const token = match[0];
    const start = match.index ?? 0;

    if (start > lastIndex) {
      parts.push(content.slice(lastIndex, start));
    }

    const end = start + token.length;
    parts.push(
      <span
        key={`${start}-${token}`}
        className={getJsonTokenClass(token, content, end)}
      >
        {token}
      </span>,
    );
    lastIndex = end;
  }

  if (lastIndex < content.length) {
    parts.push(content.slice(lastIndex));
  }

  return parts;
}

function renderCodeContent(language: string, codeContent: string): ReactNode {
  if (language === "json") {
    return (
      <code className="text-[12px] text-zinc-200 leading-relaxed">
        {codeContent.length <= MAX_TOKENIZED_JSON_CHARS
          ? renderJsonCode(codeContent)
          : codeContent}
      </code>
    );
  }

  return <code>{codeContent}</code>;
}

// "notes.md:12" or "src/app.ts:3:5": a relative file link with a line, which
// the default transform would read as a URL scheme ("notes.md:") and drop.
const RELATIVE_FILE_LINE_LINK =
  /^(?:\.{0,2}\/)?[\w.@-]+(?:\/[\w.@-]+)*\.[A-Za-z0-9]+:\d+(?::\d+)?$/;

/** Local destinations are handled by MarkdownLink and MarkdownImage. */
export function markdownUrlTransform(url: string, key = "href"): string {
  if (key === "href" && RELATIVE_FILE_LINE_LINK.test(url)) return url;
  // A Windows drive or file: URL looks like an unsupported protocol.
  if (/^(?:file:\/\/|[a-z]:)/i.test(url)) {
    if (key === "src" && resolveMessageImagePath(url)) return url;
    if (key === "href") {
      const target = resolveMessageFileLinkTargetFromHref(url);
      if (target && isAbsoluteFilePath(target.path)) return url;
    }
  }
  return defaultUrlTransform(url);
}

export const MarkdownImageSession = createContext<string | undefined>(
  undefined,
);

function MarkdownImage({ src, alt, title }: ComponentProps<"img">) {
  const sessionId = useContext(MarkdownImageSession);
  const homeId = useConversationHome();
  const path = typeof src === "string" && resolveMessageImagePath(src);
  if (sessionId && path) {
    return (
      <LocalMarkdownImage
        key={JSON.stringify([homeId, sessionId, path])}
        sessionId={sessionId}
        homeId={homeId}
        path={path}
        alt={alt}
        title={title}
      />
    );
  }
  // Markdown outside a conversation must never pass a file URL to the browser.
  const url = typeof src === "string" && defaultUrlTransform(src);
  return url ? <img src={url} alt={alt} title={title} /> : alt;
}

function LocalMarkdownImage({
  sessionId,
  homeId,
  path,
  alt,
  title,
}: {
  sessionId: string;
  homeId?: string;
  path: string;
  alt?: string;
  title?: string;
}) {
  const [src, setSrc] = useState<string | null>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    getSessionFileContent(sessionId, path, 1, signal, homeId).then(
      (file) => {
        if (!signal.aborted)
          setSrc(file.previewKind === "image" ? file.previewDataUrl : null);
      },
      () => {
        if (!signal.aborted) setSrc(null);
      },
    );
    return () => controller.abort();
  }, [sessionId, path, homeId]);
  if (src === undefined) return alt || "Loading image…";
  if (!src) return alt || "Image unavailable";
  return (
    <img
      src={src}
      alt={alt}
      title={title}
      className="h-auto max-w-full"
      onError={() => setSrc(null)}
    />
  );
}

const FilePathLinkContext =
  createContext<MarkdownRendererProps["onFilePathLinkClick"]>(undefined);

function MarkdownLink({ href, children }: ComponentProps<"a">) {
  const onFilePathLinkClick = useContext(FilePathLinkContext);
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-cyan-400 hover:text-cyan-300 underline underline-offset-2"
      onClick={(event) => {
        // A link whose target was dropped as unsafe would reload the page.
        if (!href) {
          event.preventDefault();
          return;
        }
        if (!onFilePathLinkClick) {
          return;
        }
        const handled = onFilePathLinkClick(href);
        if (handled) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      {children}
    </a>
  );
}

function MarkdownPre(props: ComponentProps<"pre"> & { node?: unknown }) {
  const { node, children } = props as ComponentProps<"pre"> & {
    node?: {
      children?: Array<{
        tagName?: string;
        properties?: { className?: string[] };
        children?: Array<{ value?: string }>;
      }>;
    };
  };
  const codeNode = node?.children?.[0];

  if (codeNode?.tagName === "code") {
    const classNames = codeNode.properties?.className || [];
    const langClass = classNames.find((c) => c.startsWith("language-"));
    const rawLanguage = langClass?.replace("language-", "") || "code";
    const language = rawLanguage.toLowerCase();
    const codeContent = codeNode.children?.map((c) => c.value).join("") || "";

    return (
      <DeckRenderer
        kind="markdown-fence"
        matchKey={language}
        props={{ language, code: codeContent }}
        renderDefault={(overrides) => {
          const nextLanguage =
            typeof overrides?.language === "string"
              ? overrides.language
              : rawLanguage;
          const nextCode =
            typeof overrides?.code === "string" ? overrides.code : codeContent;
          return (
            <div className="relative group my-2 rounded-lg overflow-hidden border border-zinc-700/50">
              <div className="flex items-center justify-between px-3 py-1.5 bg-zinc-900 border-b border-zinc-700/50">
                <span className="text-[10px] text-zinc-500 font-mono">
                  {nextLanguage}
                </span>
                <CopyButton text={nextCode} />
              </div>
              <pre className="text-xs text-zinc-300 bg-zinc-900/80 p-3 overflow-x-auto rounded-t-none!">
                {renderCodeContent(nextLanguage.toLowerCase(), nextCode)}
              </pre>
            </div>
          );
        }}
      />
    );
  }

  return <pre>{children}</pre>;
}

function MarkdownParagraph({ children }: ComponentProps<"p">) {
  return (
    <p className="text-[13px] leading-relaxed text-zinc-200 whitespace-pre-wrap my-2">
      {children}
    </p>
  );
}

// A single, unformatted line needs no Markdown syntax tree. Keep the set of
// accepted characters deliberately small and leave list markers and GFM
// autolinks to the parser too.
function isPlainParagraph(content: string): boolean {
  return (
    !content.endsWith(" ") &&
    !/^\d+\.|www\./i.test(content) &&
    /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ,.!?，。！？、:;…'’"-]*$/u.test(content)
  );
}

// Keep component types stable so live updates preserve message DOM and local state.
const markdownComponents: Components = {
  h1: (props) => {
    const { children } = props;
    return (
      <div className="text-base font-semibold text-zinc-100 mt-3 mb-1.5">
        {children}
      </div>
    );
  },
  h2: (props) => {
    const { children } = props;
    return (
      <div className="text-sm font-semibold text-zinc-100 mt-3 mb-1.5">
        {children}
      </div>
    );
  },
  h3: (props) => {
    const { children } = props;
    return (
      <div className="text-[13px] font-medium text-zinc-100 mt-3 mb-1.5">
        {children}
      </div>
    );
  },
  h4: (props) => {
    const { children } = props;
    return (
      <div className="text-[13px] font-medium text-zinc-100 mt-2 mb-1">
        {children}
      </div>
    );
  },
  h5: (props) => {
    const { children } = props;
    return (
      <div className="text-[13px] font-medium text-zinc-100 mt-2 mb-1">
        {children}
      </div>
    );
  },
  h6: (props) => {
    const { children } = props;
    return (
      <div className="text-[13px] font-medium text-zinc-100 mt-2 mb-1">
        {children}
      </div>
    );
  },
  p: MarkdownParagraph,
  a: MarkdownLink,
  img: MarkdownImage,
  strong: (props) => {
    const { children } = props;
    return <strong className="font-semibold text-zinc-50">{children}</strong>;
  },
  em: (props) => {
    const { children } = props;
    return <em className="italic text-zinc-200">{children}</em>;
  },
  code: (props) => {
    const { children } = props;
    return (
      <code className="px-1.5 py-0.5 rounded-md bg-zinc-800/70 text-zinc-100 text-[12.5px] font-mono">
        {children}
      </code>
    );
  },
  pre: MarkdownPre,
  ul: (props) => {
    const { children } = props;
    return (
      <ul className="my-2 ml-3 space-y-1 list-disc list-inside text-zinc-200">
        {children}
      </ul>
    );
  },
  ol: (props) => {
    const { children } = props;
    return (
      <ol className="my-2 ml-3 space-y-1 list-decimal list-inside text-zinc-200">
        {children}
      </ol>
    );
  },
  li: (props) => {
    const { children } = props;
    return <li className="text-[13px] leading-relaxed">{children}</li>;
  },
  blockquote: (props) => {
    const { children } = props;
    return (
      <div className="border-l-2 border-zinc-600 pl-3 my-2 text-zinc-400 italic">
        {children}
      </div>
    );
  },
  hr: () => <hr className="border-zinc-700 my-4" />,
  table: (props) => {
    const { children } = props;
    return (
      <div className="my-2 overflow-x-auto rounded-lg border border-zinc-700/50">
        <table className="w-full text-[13px]">{children}</table>
      </div>
    );
  },
  thead: (props) => {
    const { children } = props;
    return <thead className="bg-zinc-900">{children}</thead>;
  },
  tr: (props) => {
    const { children } = props;
    return (
      <tr className="border-b border-zinc-700/50 last:border-b-0">
        {children}
      </tr>
    );
  },
  th: (props) => {
    const { children } = props;
    return (
      <th className="px-3 py-2 text-left font-medium text-zinc-200">
        {children}
      </th>
    );
  },
  td: (props) => {
    const { children } = props;
    return <td className="px-3 py-2 text-zinc-300">{children}</td>;
  },
};

export const MarkdownRenderer = memo(function MarkdownRenderer(
  props: MarkdownRendererProps,
) {
  const { content, className = "", onFilePathLinkClick } = props;
  // With the macOS system font, wrapping a huge identifier can make Chrome
  // shape the entire remaining word on each line. Keep normal kerning for
  // prose, including languages that don't put spaces between words.
  const hasLongToken =
    content.length >= 1024 && /(?:^|\W)\w{1024}/.test(content);

  return (
    <div
      className={`break-words ${className}`}
      style={hasLongToken ? { fontKerning: "none" } : undefined}
    >
      {isPlainParagraph(content) ? (
        <MarkdownParagraph>{content}</MarkdownParagraph>
      ) : (
        <FilePathLinkContext.Provider value={onFilePathLinkClick}>
          <Markdown
            remarkPlugins={[remarkGfm, remarkMath]}
            rehypePlugins={[rehypeKatex]}
            components={markdownComponents}
            urlTransform={markdownUrlTransform}
          >
            {normalizeLatexMath(content)}
          </Markdown>
        </FilePathLinkContext.Provider>
      )}
    </div>
  );
});

export { getFencedCodeBlock };
