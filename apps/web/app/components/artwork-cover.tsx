"use client";

import { useSyncExternalStore } from "react";
import { lightAt, type Light } from "../../lib/artwork";
import { coverUrl, type BaseCover } from "../../lib/reading-room";
import { sceneUrl, type SceneName } from "../../lib/scenes";

const never = () => () => {};

/** The light outside where the person is; the server cannot know it. */
export const useLight = (): Light =>
  useSyncExternalStore(
    never,
    () => lightAt(new Date().getHours()),
    () => "dusk",
  );

/** The cover of a base: what was chosen for it or its own reading room. */
export function ArtworkCover({
  base,
  cover,
  className,
}: {
  base: string;
  cover?: BaseCover | null | undefined;
  className: string;
}) {
  const light = useLight();
  return (
    <span
      className={className}
      aria-hidden="true"
      style={{ backgroundImage: `url("${coverUrl(light, base, cover)}")` }}
    />
  );
}

/** A picture for the room a page has left, in the light of the hour. */
export function Scene({
  name,
  className = "",
}: {
  name: SceneName;
  className?: string;
}) {
  const light = useLight();
  return (
    <span
      className={`scene ${className}`}
      aria-hidden="true"
      style={{ backgroundImage: `url("${sceneUrl(name, light)}")` }}
    />
  );
}
