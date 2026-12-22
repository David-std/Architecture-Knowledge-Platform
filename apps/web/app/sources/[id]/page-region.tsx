"use client";

import { useCallback, useState } from "react";
import { boxStyle, type HighlightPassage } from "../../../lib/source-geometry";

/**
 * One page of the original with a passage's region drawn over it. The boxes
 * are decoration for sighted readers; the caption states the page and quotes
 * the passage, so the highlight has a text alternative.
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
  const imageRef = useCallback(
    (image: HTMLImageElement | null) => {
      if (image?.complete && image.naturalWidth) setLoadedUrl(imageUrl);
    },
    [imageUrl],
  );
  const loaded = loadedUrl === imageUrl;
  return (
    <figure className="source-region" aria-labelledby={captionId}>
      <div className="source-region-page" aria-busy={!loaded}>
        {/* eslint-disable-next-line @next/next/no-img-element -- authenticated same-origin page image, not a static asset */}
        <img
          key={imageUrl}
          ref={imageRef}
          src={imageUrl}
          alt={`Página ${passage.page} del original`}
          onLoad={() => setLoadedUrl(imageUrl)}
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
      </div>
      <figcaption id={captionId}>
        Resaltado en la página {passage.page} · {passage.label}:{" "}
        <q>{passage.text}</q>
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
    <section className="source-highlights" aria-labelledby="pasajes-resaltados">
      <h2 id="pasajes-resaltados">Pasajes resaltados</h2>
      <ul>
        {passages.map((passage) => (
          <li key={passage.key}>
            <button
              type="button"
              aria-pressed={selected === passage.key}
              onClick={() => onSelect(passage.key)}
            >
              <span className="source-fragment-meta">
                {passage.label} · p. {passage.page}
              </span>
              <span className="source-fragment-text">{passage.text}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
