"use client";
import { t } from "../../lib/i18n";

import { useState } from "react";
import { Icon } from "./icons";

/** A full identifier, path or hash: always complete, with a copy button. */
export function CopyValue({ value, label }: { value: string; label: string }) {
  const [state, setState] = useState("");
  return (
    <span className="copy-value">
      <code>{value}</code>
      <button
        type="button"
        aria-label={t`Copiar ${label}`}
        data-tip={t("Copiar")}
        onClick={() => {
          navigator.clipboard.writeText(value).then(
            () => setState(t("Copiado")),
            () => setState(t("No se pudo copiar")),
          );
        }}
      >
        <Icon name={state === t("Copiado") ? "approved" : "copy"} size={14} />
        <span className="visually-hidden" aria-live="polite">
          {state}
        </span>
      </button>
    </span>
  );
}
