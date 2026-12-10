"use client";

import { useMemo, useState } from "react";

export interface ViewerFragment {
  key: string;
  kind: "heading" | "paragraph" | "table" | "figure";
  text: string;
  page: number | null;
  label: string;
}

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
 * fragment with a page moves the PDF to that page, so a reader can check the
 * extraction against the source.
 */
export function SourceViewer({
  sourceId,
  mediaType,
  title,
  fragments,
}: {
  sourceId: string;
  mediaType: string;
  title: string;
  fragments: ViewerFragment[];
}) {
  const [page, setPage] = useState<number | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const original = `/api/sources/${encodeURIComponent(sourceId)}/original`;
  const isPdf = mediaType === "application/pdf";
  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return needle
      ? fragments.filter((item) => item.text.toLowerCase().includes(needle))
      : fragments;
  }, [filter, fragments]);

  return (
    <div className="source-viewer">
      <section className="source-original" aria-label="Documento original">
        {isPdf ? (
          <iframe
            key={page ?? 0}
            title={`Original: ${title}`}
            src={page ? `${original}#page=${page}` : original}
          />
        ) : INLINE_TEXT.has(mediaType) ? (
          <iframe title={`Original: ${title}`} src={original} />
        ) : INLINE_IMAGES.has(mediaType) ? (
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
                  onClick={() => {
                    setSelected(item.key);
                    if (item.page) setPage(item.page);
                  }}
                >
                  <span className="source-fragment-meta">
                    {KIND_LABEL[item.kind]}
                    {item.page ? ` · p. ${item.page}` : ""}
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
