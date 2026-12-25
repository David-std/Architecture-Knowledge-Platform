"use client";
import { t } from "../../lib/i18n";

import { useEffect, useState } from "react";
import { artworkUrl, LIGHT_ORDER } from "../../lib/artwork";
import { usePreference } from "../../lib/preferences";
import { useLight } from "../components/artwork-cover";

/** Heights of the strips the illustration is seen through. */
const LOUVERS = ["86%", "94%", "100%", "92%", "84%"];
const EACH = 7000;

/**
 * The pavilion through its louvers, from the light of this hour through the
 * rest of the day. It stops on request, and never starts for whoever asked
 * their system for less motion.
 */
export function SignInArt() {
  const [moving, setMoving] = usePreference("animations");
  const start = LIGHT_ORDER.indexOf(useLight());
  const [step, setStep] = useState(0);
  const at = (offset: number) =>
    LIGHT_ORDER[
      (start + step + offset + LIGHT_ORDER.length) % LIGHT_ORDER.length
    ]!;
  const next = artworkUrl(at(1));

  useEffect(() => {
    if (
      !moving ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    // Loaded ahead, so that it fades in whole.
    new Image().src = next;
    const timer = window.setTimeout(() => setStep((value) => value + 1), EACH);
    return () => window.clearTimeout(timer);
  }, [moving, next]);

  return (
    <figure className={`sign-in-art${moving ? "" : " is-still"}`}>
      <div className="louvers" aria-hidden="true">
        {LOUVERS.map((height, index) => (
          <span
            key={index}
            className="louver"
            style={{ height, "--louver": index } as React.CSSProperties}
          >
            {/* What was there stays under what arrives. */}
            {(step ? [-1, 0] : [0]).map((offset) => (
              <i
                key={step + offset}
                className={step && offset === 0 ? "is-arriving" : undefined}
                style={{ backgroundImage: `url("${artworkUrl(at(offset))}")` }}
              />
            ))}
          </span>
        ))}
      </div>
      <figcaption>
        <span>{t("Lo que sabe tu equipo, con su origen a la vista.")}</span>
        <button type="button" onClick={() => setMoving(!moving)}>
          {moving ? t("Detener el movimiento") : t("Activar el movimiento")}
        </button>
      </figcaption>
    </figure>
  );
}
