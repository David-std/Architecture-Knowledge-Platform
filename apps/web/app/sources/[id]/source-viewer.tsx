"use client";
import { localized, t } from "../../../lib/i18n";

import { joinBrokenLines } from "../../../lib/proposal-text";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ExtractedFragment } from "../../../lib/ingest";
import type { HighlightPassage } from "../../../lib/source-geometry";
import type { ReadPart } from "../../../lib/reading";
import { HighlightList, PageRegion } from "./page-region";
import { Reading } from "./reading";

export type ViewerFragment = ExtractedFragment;

const KIND_LABEL: Record<ViewerFragment["kind"], string> = localized(() => ({
  heading: t("Título"),
  paragraph: t("Párrafo"),
  table: t("Tabla"),
  figure: t("Figura"),
}));

const INLINE_IMAGES = new Set(["image/png", "image/jpeg", "image/webp"]);
/** Served as plain text by the API, so the browser shows it unrendered. */
const INLINE_TEXT = new Set(["text/plain", "text/markdown"]);

/**
 * The original document beside the fragments extracted from it. Selecting a
 * fragment with a page moves the PDF to that page. When the extractor
 * recorded where the fragment, a cited passage or a label's evidence sits on
 * the page, the viewer shows that page with the region highlighted.
 */
export function SourceViewer({
  sourceId,
  mediaType,
  title,
  fragments,
  parts,
  passages = [],
  initialHighlight,
  initialPage,
}: {
  sourceId: string;
  mediaType: string;
  title: string;
  fragments: ViewerFragment[];
  /** The document as it was read, for the formats browsers do not draw. */
  parts: readonly ReadPart[];
  /** Cited passages and label evidence with geometry, listed for keyboard use. */
  passages?: HighlightPassage[];
  /** Key of a passage or fragment to highlight when the page opens. */
  initialHighlight?: string | undefined;
  /** Where to open it when nothing is highlighted. */
  initialPage?: number | undefined;
}) {
  const fragmentHighlights = useMemo(
    () =>
      fragments.flatMap((item): HighlightPassage[] =>
        item.page && item.boxes.length
          ? [
              {
                key: item.key,
                label: KIND_LABEL[item.kind],
                text: item.text,
                page: item.page,
                boxes: item.boxes,
              },
            ]
          : [],
      ),
    [fragments],
  );
  const highlights = useMemo(
    () => new Map([...fragmentHighlights, ...passages].map((p) => [p.key, p])),
    [fragmentHighlights, passages],
  );
  const initial = initialHighlight ? highlights.get(initialHighlight) : null;
  const [page, setPage] = useState<number | null>(
    initial?.page ?? initialPage ?? null,
  );
  const [selected, setSelected] = useState<string | null>(initial?.key ?? null);
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const original = `/api/sources/${encodeURIComponent(sourceId)}/original`;
  const isPdf = mediaType === "application/pdf";
  const isImage = INLINE_IMAGES.has(mediaType);
  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return needle
      ? fragments.filter((item) => item.text.toLowerCase().includes(needle))
      : fragments;
  }, [filter, fragments]);

  const highlight =
    (isPdf || isImage) && selected ? (highlights.get(selected) ?? null) : null;
  const imageUrl = highlight
    ? isPdf
      ? `/api/sources/${encodeURIComponent(sourceId)}/pages/${highlight.page}/image`
      : original
    : null;
  const showRegion = highlight && imageUrl && failedImage !== imageUrl;

  const markFailed = useCallback(() => setFailedImage(imageUrl), [imageUrl]);
  const originalRef = useRef<HTMLElement>(null);
  const listsRef = useRef<HTMLElement>(null);
  const arrivedAt = initial?.page ?? initialPage;
  // Whoever arrives at a page finds what was read of it, not of the first one.
  useEffect(() => {
    const lists = listsRef.current;
    const first = lists?.querySelector(`[data-page="${arrivedAt}"]`);
    if (lists && first)
      lists.scrollTop +=
        first.getBoundingClientRect().top - lists.getBoundingClientRect().top;
  }, [arrivedAt]);
  const select = (key: string, itemPage: number | null) => {
    setSelected(key);
    // Choosing a passage again is how a page that failed is retried.
    setFailedImage(null);
    if (itemPage) setPage(itemPage);
    // In one column the page is above the list and may be out of view.
    if (window.matchMedia("(max-width: 960px)").matches)
      originalRef.current?.scrollIntoView({ block: "start" });
  };

  return (
    <div className="columns viewer">
      <section
        id="documento-original"
        ref={originalRef}
        className="viewer-original"
        aria-label={t("Documento original")}
      >
        {showRegion ? (
          <>
            <PageRegion
              imageUrl={imageUrl}
              passage={highlight}
              onImageError={markFailed}
            />
            <button type="button" onClick={() => setSelected(null)}>
              {isPdf
                ? t`Ver el documento completo en la página ${highlight.page}`
                : t("Ver la imagen sin resaltar")}
            </button>
          </>
        ) : isPdf ? (
          <>
            {highlight && failedImage === imageUrl ? (
              <p role="status">
                {t("No se pudo dibujar la página ")}
                {highlight.page}
                {t(
                  " con el pasaje marcado. Aquí está el documento abierto en esa página. Para volver a intentarlo, elige otra vez el pasaje.",
                )}
              </p>
            ) : null}
            <iframe
              key={page ?? 0}
              title={t`Original: ${title}`}
              src={page ? `${original}#page=${page}` : original}
            />
          </>
        ) : INLINE_TEXT.has(mediaType) ? (
          <iframe title={t`Original: ${title}`} src={original} />
        ) : isImage ? (
          <>
            {highlight ? (
              <p role="status">
                {t("No se pudo cargar la imagen con el pasaje.")}
              </p>
            ) : null}
            {/* eslint-disable-next-line @next/next/no-img-element -- authenticated same-origin original, not a static asset */}
            <img src={original} alt={t`Original: ${title}`} />
          </>
        ) : parts.length ? (
          <Reading parts={parts} original={original} selected={selected} />
        ) : (
          <div className="viewer-download">
            <p>
              {t(
                "El navegador no dibuja este formato y todavía no hay una lectura que enseñar.",
              )}
            </p>
            <a className="button" href={original}>
              {t("Descargar el original")}
            </a>
          </div>
        )}
      </section>
      <section
        ref={listsRef}
        className="viewer-lists"
        aria-label={t("Fragmentos extraídos")}
      >
        {isPdf || isImage ? (
          <HighlightList
            passages={passages}
            selected={selected}
            onSelect={(key) => select(key, highlights.get(key)?.page ?? null)}
          />
        ) : null}
        <h2>
          {t("Fragmentos extraídos ")}
          <span>({fragments.length})</span>
        </h2>
        <input
          type="search"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder={t("Filtrar fragmentos")}
          aria-label={t("Filtrar fragmentos")}
        />
        {visible.length ? (
          <ol className="viewer-list">
            {visible.map((item) => (
              <li key={item.key} data-page={item.page ?? undefined}>
                <button
                  type="button"
                  aria-pressed={selected === item.key}
                  onClick={() => select(item.key, item.page)}
                >
                  <span className="viewer-where">
                    {[
                      KIND_LABEL[item.kind],
                      item.page ? t`página ${item.page}` : null,
                      item.label ? t`hoja ${item.label}` : null,
                      item.boxes.length ? t("región marcada") : null,
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  </span>{" "}
                  <span className="viewer-text">
                    {joinBrokenLines(item.text)}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <p className="muted">
            {fragments.length
              ? t("Ningún fragmento contiene ese texto.")
              : t(
                  "Todavía no hay fragmentos. La lectura del documento sigue en curso o falló: su estado está en Procesamiento.",
                )}
          </p>
        )}
      </section>
    </div>
  );
}
