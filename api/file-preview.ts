const FILE_IMAGE_PREVIEW_MEDIA_TYPES = new Map<string, string>([
  ["avif", "image/avif"],
  ["bmp", "image/bmp"],
  ["gif", "image/gif"],
  ["ico", "image/x-icon"],
  ["jpeg", "image/jpeg"],
  ["jpg", "image/jpeg"],
  ["png", "image/png"],
  ["svg", "image/svg+xml"],
  ["webp", "image/webp"],
]);

function getFileExtension(path: string): string {
  const fileName = path.split("/").pop()?.toLowerCase() ?? "";
  const dotIndex = fileName.lastIndexOf(".");
  if (dotIndex <= 0 || dotIndex === fileName.length - 1) {
    return "";
  }
  return fileName.slice(dotIndex + 1);
}

export function getInlinePreviewDescriptor(filePath: string): {
  kind: "image" | "pdf";
  mediaType: string;
} | null {
  const extension = getFileExtension(filePath);
  const imageMediaType = FILE_IMAGE_PREVIEW_MEDIA_TYPES.get(extension);
  if (imageMediaType) {
    return {
      kind: "image",
      mediaType: imageMediaType,
    };
  }

  if (extension === "pdf") {
    return {
      kind: "pdf",
      mediaType: "application/pdf",
    };
  }

  return null;
}
