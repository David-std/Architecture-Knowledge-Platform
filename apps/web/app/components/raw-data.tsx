"use client";
import { t } from "../../lib/i18n";

import { useState } from "react";
import { textSize } from "../../lib/facts";
import { Icon } from "./icons";

/**
 * A complete record as the system stores it: copied or saved in one step,
 * and read here only on request, in a box of its own.
 */
export function RawData({
  name,
  value,
  file,
}: {
  name: string;
  value: string;
  /** File name offered when saving. */
  file: string;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState("");
  return (
    <section className="raw" aria-label={name}>
      <div className="raw-head">
        <span className="raw-name">
          <strong>{name}</strong>
          <small>
            {file.split(".").pop()?.toUpperCase()}, {textSize(value)}
          </small>
        </span>
        <span className="raw-actions">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((shown) => !shown)}
          >
            {open ? t("Ocultar") : t("Ver")}
          </button>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(value).then(
                () => setCopied(t("Copiado")),
                () => setCopied(t("No se pudo copiar")),
              );
            }}
          >
            <span aria-live="polite">{copied || t("Copiar")}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const url = URL.createObjectURL(
                new Blob([value], { type: "text/plain" }),
              );
              const link = document.createElement("a");
              link.href = url;
              link.download = file;
              link.click();
              URL.revokeObjectURL(url);
            }}
          >
            <Icon name="save" size={14} />
            {t("Guardar")}
          </button>
        </span>
      </div>
      {open ? (
        <pre tabIndex={0} aria-label={name}>
          {value}
        </pre>
      ) : null}
    </section>
  );
}
