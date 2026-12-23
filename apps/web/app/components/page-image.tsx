"use client";
import { t } from "../../lib/i18n";

import { useState, type ReactNode } from "react";

/** The first page of an original as it looks, or something else if it has none. */
export function PageImage({
  sourceId,
  children,
}: {
  sourceId: string;
  /** Shown when the original has no pages to draw. */
  children?: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) return children ?? null;
  return (
    <span className="page-image">
      {/* eslint-disable-next-line @next/next/no-img-element -- authenticated same-origin page image, not a static asset */}
      <img
        src={`/api/sources/${encodeURIComponent(sourceId)}/pages/1/image`}
        alt={t("Primera página del original")}
        ref={(image) => {
          // It may have failed before the page became interactive.
          if (image?.complete && !image.naturalWidth) setFailed(true);
        }}
        onError={() => setFailed(true)}
      />
    </span>
  );
}
