import { getInlinePreviewDescriptor } from "../api/file-preview";

export function splitPathSegments(inputPath: string): string[] {
  return inputPath.split(/[\\/]+/).filter(Boolean);
}

export function getPathBaseName(inputPath: string): string {
  const segments = splitPathSegments(inputPath);
  return segments[segments.length - 1] ?? inputPath;
}

export function getPathTail(
  inputPath: string,
  segmentCount: number = 2,
): string {
  const segments = splitPathSegments(inputPath);
  if (segments.length === 0) {
    return inputPath;
  }
  return segments.slice(-segmentCount).join("/");
}

export function stripFileReferenceSuffix(inputPath: string): string {
  const lineFragmentMatch = inputPath.match(/^(.*)#L\d+(?:C\d+)?$/i);
  if (lineFragmentMatch) {
    return lineFragmentMatch[1] ?? inputPath;
  }

  const lineSuffixMatch = inputPath.match(/^(.*?)(?::\d+){1,2}$/);
  if (lineSuffixMatch) {
    return lineSuffixMatch[1] ?? inputPath;
  }

  return inputPath;
}

const MARKDOWN_FILE_EXTENSIONS = new Set([
  "md",
  "mdown",
  "mdx",
  "mkd",
  "mkdn",
  "markdown",
]);

export function getPathExtension(inputPath: string): string {
  const normalizedPath = stripFileReferenceSuffix(inputPath.trim());
  const baseName = getPathBaseName(normalizedPath).split(/[?#]/, 1)[0] ?? "";
  const dotIndex = baseName.lastIndexOf(".");
  if (dotIndex <= 0 || dotIndex === baseName.length - 1) {
    return "";
  }
  return baseName.slice(dotIndex + 1).toLowerCase();
}

export function isMarkdownPath(inputPath: string): boolean {
  return MARKDOWN_FILE_EXTENSIONS.has(getPathExtension(inputPath));
}

export interface ParsedFileReference {
  path: string;
  line: number | null;
  column: number | null;
}

export function parseFileReference(inputPath: string): ParsedFileReference {
  const fragmentMatch = inputPath.match(/^(.*)#L(\d+)(?:C(\d+))?$/i);
  if (fragmentMatch) {
    return {
      path: fragmentMatch[1] ?? inputPath,
      line: Number.parseInt(fragmentMatch[2] ?? "", 10) || null,
      column: fragmentMatch[3]
        ? Number.parseInt(fragmentMatch[3], 10) || null
        : null,
    };
  }

  const lineColumnSuffixMatch = inputPath.match(/^(.*):(\d+):(\d+)$/);
  if (lineColumnSuffixMatch) {
    return {
      path: lineColumnSuffixMatch[1] ?? inputPath,
      line: Number.parseInt(lineColumnSuffixMatch[2] ?? "", 10) || null,
      column: Number.parseInt(lineColumnSuffixMatch[3] ?? "", 10) || null,
    };
  }

  const lineSuffixMatch = inputPath.match(/^(.*):(\d+)$/);
  if (lineSuffixMatch) {
    return {
      path: lineSuffixMatch[1] ?? inputPath,
      line: Number.parseInt(lineSuffixMatch[2] ?? "", 10) || null,
      column: null,
    };
  }

  return {
    path: inputPath,
    line: null,
    column: null,
  };
}

export interface ResolvedProjectFileLinkTarget {
  path: string;
  line: number | null;
  column: number | null;
}

export function isAbsoluteFilePath(path: string): boolean {
  return /^(?:[A-Za-z]:)?[\\/](?![\\/])/.test(path) || path.startsWith("\\\\");
}

// Codex on Windows may report an extended-length path, while Git reports
// the same checkout with drive letters and forward slashes.
function displayPath(input: string): string {
  return input
    .replace(/^\\\\\?\\UNC\\/i, "\\\\")
    .replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, "")
    .replace(/\\/g, "/")
    .replace(/(^|\/)(?:\.\/)+/g, "$1");
}

/** Keep absolute paths outside the current workspace intact, even for other known projects. */
export function toWorkspaceFilePath(
  input: string,
  projectPath?: string | null,
): string {
  const normalized = displayPath(input);
  const unc = normalized.startsWith("//");
  const path = unc ? normalized : normalized.replace(/\/{2,}/g, "/");
  if (!unc && !isAbsoluteFilePath(path)) return path;
  if (!projectPath?.trim()) return unc ? input : path;
  const project = displayPath(projectPath).replace(/\/+$/, "");
  const windows = /^[a-z]:/i.test(project) || project.startsWith("//");
  const root = windows ? project.toLowerCase() : project;
  const target = windows ? path.toLowerCase() : path;
  if (target === root) return "";
  if (target.startsWith(root + "/")) return path.slice(root.length + 1);
  return unc ? input : path;
}

/** Only paths inside the active project become editable, project-relative files. */
export function resolveMessageFileLinkTargetFromHref(
  href: string,
  projectPath?: string | null,
): ResolvedProjectFileLinkTarget | null {
  let candidate = href.trim();
  if (/^(?:mailto|tel):/i.test(candidate)) return null;
  if (/^file:\/\//i.test(candidate)) {
    try {
      const url = new URL(candidate);
      if (url.hostname) return null;
      candidate = url.pathname.replace(/^\/([a-z]:\/)/i, "$1") + url.hash;
    } catch {
      return null;
    }
  }

  // Split the line before decoding, so an encoded '#' in a filename stays literal.
  const reference = parseFileReference(candidate);
  let path = reference.path;
  try {
    path = decodeURIComponent(path);
  } catch {
    // A file name can contain a literal percent sign.
  }
  path = path.trim();
  // A native UNC reference is only a file link within the active share.
  // Never turn a protocol-relative URL or a link to another host into a read.
  if (path.startsWith("\\\\")) path = toWorkspaceFilePath(path, projectPath);
  path = path.replace(/\\/g, "/");
  if (
    !path ||
    path.startsWith("//") ||
    path.startsWith("#") ||
    path.startsWith("?") ||
    path.includes("\0") ||
    path.split("/").includes("..") ||
    (/^[a-z][a-z\d+.-]*:/i.test(path) && !isAbsoluteFilePath(path))
  ) {
    return null;
  }

  path = toWorkspaceFilePath(path, projectPath);
  return path ? { ...reference, path } : null;
}

/** Only explicit local image paths can use a conversation's file preview. */
export function resolveMessageImagePath(src: string): string | null {
  const target = resolveMessageFileLinkTargetFromHref(src);
  if (!target || !isAbsoluteFilePath(target.path)) return null;
  return getInlinePreviewDescriptor(target.path)?.kind === "image"
    ? target.path
    : null;
}

export function resolveProjectFileLinkTargetFromHref(
  href: string,
  projectPath: string,
): ResolvedProjectFileLinkTarget | null {
  if (!projectPath.trim()) return null;
  const target = resolveMessageFileLinkTargetFromHref(href, projectPath);
  return target && !isAbsoluteFilePath(target.path) ? target : null;
}

export function resolveProjectRelativePathFromHref(
  href: string,
  projectPath: string,
): string | null {
  return resolveProjectFileLinkTargetFromHref(href, projectPath)?.path ?? null;
}
