import { t } from "./i18n";
/** Presentation rules for uploading sources from the Web. */

import { pageBoxes, type PageBox } from "./source-geometry";

const DOCUMENTS =
  ".pdf,.docx,.pptx,.xlsx,.epub,.png,.jpg,.jpeg,.webp,.tif,.tiff,.md,.markdown,.txt,.csv,.html,.htm";

/** What can be added here; audio, only where something writes it down. */
export const acceptedUploads = (audio: boolean) => ({
  types: audio ? `${DOCUMENTS},.mp3,.wav` : DOCUMENTS,
  label: audio
    ? t(
        "PDF, Word, PowerPoint, Excel, EPUB, imágenes (PNG, JPEG, WebP, TIFF), audio (MP3, WAV), Markdown, texto, CSV y HTML",
      )
    : t(
        "PDF, Word, PowerPoint, Excel, EPUB, imágenes (PNG, JPEG, WebP, TIFF), Markdown, texto, CSV y HTML",
      ),
});

export type UploadStatus =
  "pending" | "uploading" | "queued" | "already" | "error";

/** What to tell the person when an upload is refused. */
export function uploadErrorMessage(status: number, code?: string): string {
  if (code === "TRANSCRIPTION_NOT_CONFIGURED")
    return t("Este servidor no transcribe audio.");
  if (code === "UPLOAD_MEDIA_NOT_ACCEPTED" || status === 415)
    return t(
      "Formato no admitido, o el contenido no coincide con la extensión.",
    );
  if (status === 413) return t("Supera el tamaño máximo permitido.");
  if (code === "UPLOAD_EMPTY") return t("El archivo está vacío.");
  if (code === "RAW_STORE_UNAVAILABLE")
    return t(
      "El almacenamiento de originales no está disponible; avisa al operador.",
    );
  if (status === 403)
    return t("No tienes permiso para añadir fuentes a esta base.");
  if (status === 401) return t("La sesión caducó; vuelve a entrar.");
  return t("No se pudo subir el archivo.");
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Page number of an extraction locator, when it has one. */
export function locatorPage(
  locator: Record<string, unknown> | undefined,
): number | null {
  const page = locator?.page;
  return typeof page === "number" && Number.isInteger(page) && page > 0
    ? page
    : null;
}

interface ArtifactItemLike {
  id?: string;
  text?: string;
  locator?: Record<string, unknown>;
  headers?: string[];
  rows?: string[][];
}

export interface ExtractedFragment {
  key: string;
  kind: "heading" | "paragraph" | "table" | "figure";
  text: string;
  page: number | null;
  label: string;
  /** Where the fragment sits on its page; empty without extractor geometry. */
  boxes: PageBox[];
}

/**
 * Fragments of an extraction in reading order: by page when known, then by
 * line when the extractor recorded it, then by the order it emitted them. Tables read as their header row
 * followed by their first rows; empty items are dropped.
 */
export function artifactFragments(document: {
  headings?: ArtifactItemLike[];
  paragraphs?: ArtifactItemLike[];
  tables?: ArtifactItemLike[];
  figures?: ArtifactItemLike[];
}): ExtractedFragment[] {
  const groups: Array<[ExtractedFragment["kind"], ArtifactItemLike[]]> = [
    ["heading", document.headings ?? []],
    ["paragraph", document.paragraphs ?? []],
    ["table", document.tables ?? []],
    ["figure", document.figures ?? []],
  ];
  const fragments: Array<
    ExtractedFragment & { order: number; line: number | null }
  > = [];
  let order = 0;
  for (const [kind, items] of groups)
    for (const [index, item] of items.entries()) {
      const text =
        kind === "table"
          ? [item.headers ?? [], ...(item.rows ?? []).slice(0, 5)]
              .filter((row) => row.length)
              .map((row) => row.join(" | "))
              .join("\n") ||
            (item.text ?? "")
          : (item.text ?? "");
      if (!text.trim()) continue;
      const sheet = item.locator?.sheet;
      fragments.push({
        key: item.id ?? `${kind}-${index}`,
        kind,
        text: text.trim(),
        page: locatorPage(item.locator),
        label: typeof sheet === "string" ? sheet : "",
        boxes: locatorPage(item.locator)
          ? pageBoxes(item.locator?.page_boxes)
          : [],
        order: order++,
        line:
          typeof item.locator?.start_line === "number"
            ? item.locator.start_line
            : null,
      });
    }
  // Lines order headings among paragraphs, but only if every fragment has one.
  const byLine = fragments.every((fragment) => fragment.line !== null);
  return fragments
    .sort(
      (a, b) =>
        (a.page ?? Number.MAX_SAFE_INTEGER) -
          (b.page ?? Number.MAX_SAFE_INTEGER) ||
        (byLine ? a.line! - b.line! : 0) ||
        a.order - b.order,
    )
    .map(({ order: _order, line: _line, ...fragment }) => fragment);
}
