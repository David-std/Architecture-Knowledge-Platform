"use client";

import { useState } from "react";
import { Icon } from "./icons";

/** A full identifier, path or hash: always complete, with a copy button. */
export function CopyValue({ value, label }: { value: string; label: string }) {
  const [state, setState] = useState<"" | "Copiado" | "No se pudo copiar">("");
  return (
    <span className="copy-value">
      <code>{value}</code>
      <button
        type="button"
        aria-label={`Copiar ${label}`}
        data-tip="Copiar"
        onClick={() => {
          navigator.clipboard.writeText(value).then(
            () => setState("Copiado"),
            () => setState("No se pudo copiar"),
          );
        }}
      >
        <Icon name={state === "Copiado" ? "approved" : "copy"} size={14} />
        <span className="visually-hidden" aria-live="polite">
          {state}
        </span>
      </button>
    </span>
  );
}
