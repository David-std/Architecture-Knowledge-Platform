"use client";
import { t } from "../../lib/i18n";

import { useFormStatus } from "react-dom";
import { usePreference } from "../../lib/preferences";
import { shelfImage } from "../../lib/shelf";

const REST = shelfImage(false);
const LIT = shelfImage(true);

/**
 * A lens going along the shelves: slowly while nothing is asked, briskly
 * while something is being looked for. Decoration; the words beside it say
 * what is happening. It can be stopped, and stays still for whoever asked
 * their system for less motion.
 */
export function Searching({ busy }: { busy: string | null }) {
  const [moving, setMoving] = usePreference("animations");
  return (
    <div
      className={`searching${busy ? " is-busy" : ""}${moving ? "" : " is-still"}`}
    >
      <div className="searching-scene" aria-hidden="true">
        <div style={{ backgroundImage: REST }} />
        <div className="searching-lit" style={{ backgroundImage: LIT }} />
        <span className="searching-lens" />
      </div>
      {busy ? (
        <p className="searching-text" role="status">
          {busy}
        </p>
      ) : (
        <button
          type="button"
          className="searching-toggle"
          onClick={() => setMoving(!moving)}
        >
          {moving ? t("Detener el movimiento") : t("Activar el movimiento")}
        </button>
      )}
    </div>
  );
}

/** Inside the search form: at rest until there is a search, then at work. */
export function SearchScene({
  resting,
  children,
}: {
  /** Nothing has been searched yet. */
  resting: boolean;
  children?: React.ReactNode;
}) {
  const { pending, data } = useFormStatus();
  if (!pending && !resting) return null;
  const words = String(data?.get("q") ?? "").trim();
  return (
    <>
      <Searching
        busy={pending ? t`Buscando${words ? t` «${words}»` : ""}…` : null}
      />
      {pending ? null : children}
    </>
  );
}
