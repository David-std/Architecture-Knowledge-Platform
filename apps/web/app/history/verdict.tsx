"use client";
import { useId, useState } from "react";
import { t } from "../../lib/i18n";
import { VERDICTS, type Verdict } from "../../lib/history";
import { Icon, type IconName } from "../components/icons";
import { Field } from "../components/field";

const MARKS: Readonly<Record<Verdict, IconName>> = {
  AGREES: "approved",
  AMENDS: "draft",
  REPLACES: "undo",
  UNRELATED: "less",
};

/** What happens to an approved document when the decision is approved too. */
export function VerdictFields({
  documentId,
  title,
  body,
}: {
  documentId: string;
  title: string;
  body: string;
}) {
  const [verdict, setVerdict] = useState<Verdict | "">("");
  const group = useId();
  return (
    <>
      <input type="hidden" name="documentId" value={documentId} />
      <div className="verdicts" role="radiogroup" aria-label={title}>
        {(Object.entries(VERDICTS()) as Array<[Verdict, string]>).map(
          ([value, label]) => (
            <label key={value} htmlFor={`${group}-${value}`}>
              <input
                id={`${group}-${value}`}
                type="radio"
                name={`verdict-${documentId}`}
                value={value}
                checked={verdict === value}
                onChange={() => setVerdict(value)}
                required
              />
              <Icon name={MARKS[value]} size={16} />
              {label}
            </label>
          ),
        )}
      </div>
      {verdict && verdict !== "UNRELATED" ? (
        <div className="verdict-more">
          {verdict === "REPLACES" ? (
            <p className="muted">
              {t(
                "Al aprobarse la decisión, este documento deja de estar vigente.",
              )}
            </p>
          ) : null}
          {verdict === "AMENDS" ? (
            <Field label={t("Cómo debe quedar")}>
              <textarea
                name={`text-${documentId}`}
                defaultValue={body}
                rows={12}
                required
              />
            </Field>
          ) : null}
          <Field label={t("Por qué")} optional>
            <input name={`why-${documentId}`} maxLength={2000} />
          </Field>
        </div>
      ) : null}
    </>
  );
}
