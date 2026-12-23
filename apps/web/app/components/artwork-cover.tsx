"use client";

import { useSyncExternalStore } from "react";
import { artworkUrl, lightAt, type Light } from "../../lib/artwork";

const never = () => () => {};

/** The light outside where the person is; the server cannot know it. */
export const useLight = (): Light =>
  useSyncExternalStore(
    never,
    () => lightAt(new Date().getHours()),
    () => "dusk",
  );

/** The illustration as a cover, in the light of the hour. */
export function ArtworkCover({ className }: { className: string }) {
  const light = useLight();
  return (
    <span
      className={className}
      aria-hidden="true"
      style={{ backgroundImage: `url("${artworkUrl(light)}")` }}
    />
  );
}
