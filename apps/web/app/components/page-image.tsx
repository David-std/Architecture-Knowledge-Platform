"use client";
import { t } from "../../lib/i18n";

import { useState, type ReactNode } from "react";

/** A page of an original as it looks, the first unless told, or something else if it has none. */
export function PageImage({
  sourceId,
  page = 1,
  children,
}: {
  sourceId: string;
  page?: number;
  /** Shown when the original has no pages to draw. */
  children?: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) return children ?? null;
  return (
    <span className="page-image">
      {/* eslint-disable-next-line @next/next/no-img-element -- authenticated same-origin page image, not a static asset */}
      <img
        src={`/api/sources/${encodeURIComponent(sourceId)}/pages/${page}/image`}
        alt={
          page === 1
            ? t("Primera página del original")
            : t`Página ${page} del original`
        }
        loading="lazy"
        ref={(image) => {
          // It may have failed before the page became interactive.
          if (image?.complete && !image.naturalWidth) setFailed(true);
        }}
        onError={() => setFailed(true)}
      />
    </span>
  );
}
