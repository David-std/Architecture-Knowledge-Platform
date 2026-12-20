"use client";

import { useMemo, useState } from "react";
import type { ExtractedFragment } from "../../../lib/ingest";
import type { HighlightPassage } from "../../../lib/source-geometry";
import { HighlightList, PageRegion } from "./page-region";

export type ViewerFragment = ExtractedFragment;

const KIND_LABEL: Record<ViewerFragment["kind"], string> = {
  heading: "Título",
  paragraph: "Párrafo",
  table: "Tabla",
  figure: "Figura",
};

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
  passages = [],
  initialHighlight,
}: {
  sourceId: string;
  mediaType: string;
  title: string;
  fragments: ViewerFragment[];
  /** Cited passages and label evidence with geometry, listed for keyboard use. */
  passages?: HighlightPassage[];
  /** Key of a passage or fragment to highlight when the page opens. */
  initialHighlight?: string | undefined;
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
  const [page, setPage] = useState<number | null>(initial?.page ?? null);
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

  const select = (key: string, itemPage: number | null) => {
    setSelected(key);
    if (itemPage) setPage(itemPage);
  };

  return (
    <div className="source-viewer">
      <section
        id="documento-original"
        className="source-original"
        aria-label="Documento original"
      >
        {showRegion ? (
          <>
            <PageRegion
              imageUrl={imageUrl}
              passage={highlight}
              onImageError={() => setFailedImage(imageUrl)}
            />
            <button
              type="button"
              className="source-region-close"
              onClick={() => setSelected(null)}
            >
              {isPdf
                ? `Ver el documento completo en la p. ${highlight.page}`
                : "Ver la imagen sin resaltar"}
            </button>
          </>
        ) : isPdf ? (
          <>
            {highlight && failedImage === imageUrl ? (
              <p className="kb-empty" role="status">
                No se pudo dibujar la página {highlight.page}; el documento está
                abierto en esa página.
              </p>
            ) : null}
            <iframe
              key={page ?? 0}
              title={`Original: ${title}`}
              src={page ? `${original}#page=${page}` : original}
            />
          </>
        ) : INLINE_TEXT.has(mediaType) ? (
          <iframe title={`Original: ${title}`} src={original} />
        ) : isImage ? (
          // eslint-disable-next-line @next/next/no-img-element -- authenticated same-origin original, not a static asset
          <img src={original} alt={`Original: ${title}`} />
        ) : (
          <div className="source-original-download">
            <p>
              Este formato no se muestra en el navegador. Los fragmentos de la
              derecha son lo que se extrajo de él.
            </p>
            <a href={original}>Descargar el original</a>
          </div>
        )}
      </section>
      <section className="source-fragments" aria-label="Fragmentos extraídos">
        {isPdf || isImage ? (
          <HighlightList
            passages={passages}
            selected={selected}
            onSelect={(key) => select(key, highlights.get(key)?.page ?? null)}
          />
        ) : null}
        <div className="source-fragments-head">
          <h2>Fragmentos extraídos</h2>
          <span>{fragments.length}</span>
        </div>
        <input
          type="search"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Filtrar fragmentos"
          aria-label="Filtrar fragmentos"
        />
        {visible.length ? (
          <ol>
            {visible.map((item) => (
              <li key={item.key}>
                <button
                  type="button"
                  aria-pressed={selected === item.key}
                  onClick={() => select(item.key, item.page)}
                >
                  <span className="source-fragment-meta">
                    {KIND_LABEL[item.kind]}
                    {item.page ? ` · p. ${item.page}` : ""}
                    {item.boxes.length ? " · región marcada" : ""}
                    {item.label ? ` · ${item.label}` : ""}
                  </span>
                  <span className="source-fragment-text">{item.text}</span>
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <p className="kb-empty">
            {fragments.length
              ? "Ningún fragmento contiene ese texto."
              : "Aún no hay fragmentos: la extracción sigue en curso o falló."}
          </p>
        )}
      </section>
    </div>
  );
}
