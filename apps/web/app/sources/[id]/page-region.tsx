"use client";
import { t } from "../../../lib/i18n";

import { useCallback, useState } from "react";
import { boxStyle, type HighlightPassage } from "../../../lib/source-geometry";

/** Width over height of a letter page, until a real page has been measured. */
const FIRST_PAGE_RATIO = "612 / 792";

/**
 * One page of the original with a passage's region drawn over it. The boxes
 * are decoration for sighted readers; the caption states the page and quotes
 * the passage, so the highlight has a text alternative. While the page image
 * loads its space is kept, with the size of the last page shown.
 */
export function PageRegion({
  imageUrl,
  passage,
  onImageError,
}: {
  imageUrl: string;
  passage: HighlightPassage;
  onImageError?: () => void;
}) {
  const captionId = `region-${passage.key}`;
  // The boxes belong to one page image: they appear only once it has loaded.
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [ratio, setRatio] = useState(FIRST_PAGE_RATIO);
  const show = useCallback(
    (image: HTMLImageElement) => {
      setLoadedUrl(imageUrl);
      setRatio(`${image.naturalWidth} / ${image.naturalHeight}`);
    },
    [imageUrl],
  );
  const imageRef = useCallback(
    (image: HTMLImageElement | null) => {
      // It may have loaded or failed before the page became interactive.
      if (!image?.complete) return;
      if (image.naturalWidth) show(image);
      else onImageError?.();
    },
    [show, onImageError],
  );
  const loaded = loadedUrl === imageUrl;
  return (
    <figure className="source-region" aria-labelledby={captionId}>
      <div
        className="region-page"
        aria-busy={!loaded}
        style={{ aspectRatio: ratio }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- authenticated same-origin page image, not a static asset */}
        <img
          key={imageUrl}
          ref={imageRef}
          src={imageUrl}
          alt={t`Página ${passage.page} del original`}
          onLoad={(event) => show(event.currentTarget)}
          onError={onImageError}
        />
        {passage.boxes.map((box, index) => (
          <span
            key={index}
            className="source-region-box"
            style={boxStyle(box)}
            aria-hidden="true"
          />
        ))}
        {loaded ? null : (
          <p className="region-loading">
            {t("Cargando la página ")}
            {passage.page}…
          </p>
        )}
      </div>
      <p className="visually-hidden" role="status">
        {loaded
          ? t`Página ${passage.page} cargada`
          : t`Cargando la página ${passage.page}`}
      </p>
      <figcaption id={captionId}>
        {t("Resaltado en la página ")}
        {passage.page}. {passage.label}: <q>{passage.text}</q>
      </figcaption>
    </figure>
  );
}

/**
 * The passages that can be highlighted, as a list of buttons, so a keyboard
 * or screen-reader user reaches each highlight without the picture.
 */
export function HighlightList({
  passages,
  selected,
  onSelect,
}: {
  passages: HighlightPassage[];
  selected: string | null;
  onSelect: (key: string) => void;
}) {
  if (!passages.length) return null;
  return (
    <section aria-labelledby="pasajes-resaltados">
      <h2 id="pasajes-resaltados">{t("Pasajes resaltados")}</h2>
      <ul className="viewer-list">
        {passages.map((passage) => (
          <li key={passage.key}>
            <button
              type="button"
              aria-pressed={selected === passage.key}
              onClick={() => onSelect(passage.key)}
            >
              <span className="viewer-where">
                {passage.label}
                {t(", página ")}
                {passage.page}
              </span>{" "}
              <span className="viewer-text">{passage.text}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
