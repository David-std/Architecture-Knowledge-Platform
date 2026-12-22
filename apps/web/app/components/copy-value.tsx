"use client";

import { useState } from "react";

/** A full identifier, path or hash: always complete, with a copy button. */
export function CopyValue({ value, label }: { value: string; label: string }) {
  const [state, setState] = useState<"" | "Copiado" | "No se pudo copiar">("");
  return (
    <span className="copy-value">
      <code>{value}</code>
      <button
        type="button"
        aria-label={`Copiar ${label}`}
        onClick={() => {
          navigator.clipboard.writeText(value).then(
            () => setState("Copiado"),
            () => setState("No se pudo copiar"),
          );
        }}
      >
        <span aria-live="polite">{state || "Copiar"}</span>
      </button>
    </span>
  );
}
