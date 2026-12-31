/**
 * Which uploaded files the platform accepts, decided from the bytes as well as
 * the name: a file whose content does not match its extension is refused, so a
 * renamed executable or HTML page cannot enter as a "PDF". Text formats must be
 * valid UTF-8 without NUL bytes.
 */

export interface UploadMedia {
  mediaType: string;
  extension: string;
  /** Whether a browser may display the original inline (PDF and raster images). */
  inline: boolean;
}

const startsWith = (bytes: Uint8Array, signature: number[], offset = 0) =>
  signature.every((value, index) => bytes[offset + index] === value);

const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

const BINARY: Array<{
  extensions: string[];
  mediaType: string;
  inline: boolean;
  matches: (bytes: Uint8Array) => boolean;
}> = [
  {
    extensions: ["pdf"],
    mediaType: "application/pdf",
    inline: true,
    matches: (b) => startsWith(b, ascii("%PDF-")),
  },
  {
    extensions: ["png"],
    mediaType: "image/png",
    inline: true,
    matches: (b) =>
      startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  },
  {
    extensions: ["jpg", "jpeg"],
    mediaType: "image/jpeg",
    inline: true,
    matches: (b) => startsWith(b, [0xff, 0xd8, 0xff]),
  },
  {
    extensions: ["webp"],
    mediaType: "image/webp",
    inline: true,
    matches: (b) =>
      startsWith(b, ascii("RIFF")) && startsWith(b, ascii("WEBP"), 8),
  },
  {
    extensions: ["tif", "tiff"],
    mediaType: "image/tiff",
    inline: false,
    matches: (b) =>
      startsWith(b, [0x49, 0x49, 0x2a, 0x00]) ||
      startsWith(b, [0x4d, 0x4d, 0x00, 0x2a]),
  },
  {
    extensions: ["docx"],
    mediaType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    inline: false,
    matches: (b) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]),
  },
  {
    extensions: ["pptx"],
    mediaType:
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    inline: false,
    matches: (b) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]),
  },
  {
    extensions: ["xlsx"],
    mediaType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    inline: false,
    matches: (b) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]),
  },
  {
    extensions: ["epub"],
    mediaType: "application/epub+zip",
    inline: false,
    matches: (b) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]),
  },
  {
    extensions: ["mp3"],
    mediaType: "audio/mpeg",
    inline: false,
    matches: (b) => startsWith(b, ascii("ID3")) || startsWith(b, [0xff, 0xfb]),
  },
  {
    extensions: ["wav"],
    mediaType: "audio/wav",
    inline: false,
    matches: (b) =>
      startsWith(b, ascii("RIFF")) && startsWith(b, ascii("WAVE"), 8),
  },
];

const TEXT: Record<string, string> = {
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  csv: "text/csv",
  html: "text/html",
  htm: "text/html",
};

export const ACCEPTED_UPLOAD_EXTENSIONS = [
  ...BINARY.flatMap((entry) => entry.extensions),
  ...Object.keys(TEXT),
];

/** A safe display name: the base name only, without control characters. */
export function sanitizeUploadName(name: string): string {
  const base = name.split(/[\\/]/u).pop() ?? "";
  const clean = base
    .replace(/[\u0000-\u001f\u007f]/gu, "")
    .trim()
    .slice(0, 200);
  return clean || "upload";
}

export function detectUploadMedia(
  bytes: Uint8Array,
  fileName: string,
): UploadMedia | null {
  const extension = /\.([a-z0-9]{1,10})$/iu.exec(fileName)?.[1]?.toLowerCase();
  if (!extension || bytes.length === 0) return null;
  const binary = BINARY.find((entry) => entry.extensions.includes(extension));
  if (binary)
    return binary.matches(bytes)
      ? { mediaType: binary.mediaType, extension, inline: binary.inline }
      : null;
  const textType = TEXT[extension];
  if (!textType) return null;
  if (bytes.includes(0)) return null;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  return { mediaType: textType, extension, inline: false };
}
