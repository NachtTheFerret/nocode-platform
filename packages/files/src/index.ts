// What the file service accepts and how its files are addressed, shared by the API, its
// storage and the front. The checks themselves run on the server, on the file content.

/** Images, by type, with the extensions they may have. Checked by sharp. */
export const IMAGE_TYPES: Record<string, string[]> = {
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/webp": [".webp"],
  "image/avif": [".avif"],
  "image/gif": [".gif"],
};

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** That of imgproxy, with images: IMGPROXY_MAX_SRC_RESOLUTION, 50 megapixels by default. */
export const MAX_IMAGE_PIXELS = 50_000_000;

/** Other files, by type, with the extensions they may have. Served as downloads. */
export const DOCUMENT_TYPES: Record<string, string[]> = {
  "application/pdf": [".pdf"],
  "application/zip": [".zip"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"],
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": [".pptx"],
  "application/vnd.oasis.opendocument.text": [".odt"],
  "application/vnd.oasis.opendocument.spreadsheet": [".ods"],
  "application/vnd.oasis.opendocument.presentation": [".odp"],
};

/** Text has no signature: it is recognized by its extension and by being UTF-8. */
export const TEXT_TYPES: Record<string, string[]> = {
  "text/plain": [".txt"],
  "text/csv": [".csv"],
  "text/markdown": [".md"],
};

export const MAX_FILE_BYTES = 50 * 1024 * 1024;

const ACCEPTED_TYPES = { ...IMAGE_TYPES, ...DOCUMENT_TYPES, ...TEXT_TYPES };

/** The extensions a file of this type may have, the usual one first. */
export function extensionsOf(contentType: string) {
  return ACCEPTED_TYPES[contentType.split(";")[0]!] ?? [];
}

/** For the `accept` attribute of a file input. */
export const ACCEPTED_FILES = [
  ...Object.keys(IMAGE_TYPES),
  ...Object.values(DOCUMENT_TYPES).flat(),
  ...Object.values(TEXT_TYPES).flat(),
].join(",");

// feature:images
/** Widths of the imgproxy presets `w<width>`, defined by IMGPROXY_PRESETS in docker/imgproxy.env. */
export const IMAGE_WIDTHS = [320, 640, 960, 1280, 1920] as const;

export type ImageWidth = (typeof IMAGE_WIDTHS)[number];

/**
 * URL of a stored image resized by imgproxy. Without an extension, imgproxy picks AVIF or
 * WebP from the Accept header. Its URLs are not signed: only the presets are allowed.
 */
export function imageUrl(baseUrl: string, fileId: string, width: ImageWidth) {
  return `${baseUrl}/_/w${width}/plain/${fileId}`;
}

/** srcset of an image, without widths beyond the original: imgproxy does not enlarge. */
export function imageSrcSet(baseUrl: string, fileId: string, originalWidth: number) {
  const widths = IMAGE_WIDTHS.filter((width) => width <= originalWidth);
  return (widths.length > 0 ? widths : [IMAGE_WIDTHS[0]])
    .map((width) => `${imageUrl(baseUrl, fileId, width)} ${Math.min(width, originalWidth)}w`)
    .join(", ");
}
// end feature:images

const units = ["B", "KB", "MB", "GB"];

export function formatBytes(bytes: number) {
  let value = bytes;
  let unit = 0;
  // 1023.95 KB would show as 1024.0 KB: the next unit then.
  while (value >= 1023.95 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

/**
 * A first check in the browser, from the name, type and size it reports, to spare a doomed
 * upload. The API decides, from the content.
 */
export function uploadProblem({ name, size, type }: { name: string; size: number; type: string }) {
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".")).toLowerCase() : "";
  const image = type
    ? Object.hasOwn(IMAGE_TYPES, type)
    : Object.values(IMAGE_TYPES).some((extensions) => extensions.includes(extension));
  const other = [...Object.values(DOCUMENT_TYPES), ...Object.values(TEXT_TYPES)].some(
    (extensions) => extensions.includes(extension),
  );
  if (!image && !other) {
    return "This type of file is not accepted";
  }
  const limit = image ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
  return size > limit ? `The file is larger than ${formatBytes(limit)}` : undefined;
}
