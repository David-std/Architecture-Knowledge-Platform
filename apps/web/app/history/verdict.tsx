"use client";
import { useState } from "react";
import { t } from "../../lib/i18n";
import { VERDICTS, type Verdict } from "../../lib/history";
import { Field } from "../components/field";

/** How a decision stands beside an approved document, and what it changes. */
export function VerdictFields({
  documentId,
  body,
}: {
  documentId: string;
  body: string;
}) {
  const [verdict, setVerdict] = useState<Verdict | "">("");
  return (
    <>
      <input type="hidden" name="documentId" value={documentId} />
      <Field label={t("Cómo queda con lo que propones")}>
        <select
          name={`verdict-${documentId}`}
          value={verdict}
          onChange={(event) => setVerdict(event.target.value as Verdict)}
          required
        >
          <option value="" disabled>
            {t("Elige")}
          </option>
          {Object.entries(VERDICTS()).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      {verdict === "AMENDS" ? (
        <Field label={t("Cómo debe quedar")}>
          <textarea
            name={`text-${documentId}`}
            defaultValue={body}
            rows={10}
            required
          />
        </Field>
      ) : null}
      {verdict === "REPLACES" ? (
        <p className="muted">
          {t("Al aprobarse la decisión, este documento deja de estar vigente.")}
        </p>
      ) : null}
      {verdict && verdict !== "UNRELATED" ? (
        <Field label={t("Por qué")} optional>
          <input name={`why-${documentId}`} maxLength={2000} />
        </Field>
      ) : null}
    </>
  );
}
