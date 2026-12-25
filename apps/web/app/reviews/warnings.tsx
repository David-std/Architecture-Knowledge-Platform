import { t } from "../../lib/i18n";
import {
  issueWarnings,
  shortWarnings,
  type ReviewWarning,
} from "../../lib/validation-issues";
import { Section, Status, TechDetails } from "../components/ui";

/** The reasons to look twice at a proposal: the mark and a few words each. */
export function WarningMarks({ validation }: { validation: unknown }) {
  const reasons = shortWarnings(issueWarnings(validation));
  if (!reasons.length) return null;
  return (
    <span className="marks">
      {reasons.map((reason) => (
        <Status key={reason} tone="attention" icon="alert">
          {reason}
        </Status>
      ))}
    </span>
  );
}

/** What happened, why it matters and what to do, for each thing to look at. */
export function Warnings({
  title,
  warnings,
}: {
  title: string;
  warnings: readonly ReviewWarning[];
}) {
  if (!warnings.length) return null;
  return (
    <Section id="review-warnings" title={title}>
      <ul className="boxes warnings">
        {warnings.map((warning, index) => (
          <li className="box" key={index}>
            <Status
              tone={warning.severity === "ERROR" ? "critical" : "attention"}
              icon="alert"
            >
              {warning.short}
            </Status>
            <h3>{warning.what}</h3>
            {warning.excerpt ? (
              <pre>
                <code>{warning.excerpt}</code>
              </pre>
            ) : null}
            {warning.why ? <p>{warning.why}</p> : null}
            {warning.next ? (
              <p>
                <strong>{t("Qué hacer:")}</strong> {warning.next}
              </p>
            ) : null}
            {warning.code ? (
              <TechDetails
                items={[
                  [t("Ruta"), warning.path],
                  [t("Código"), warning.code],
                  [t("Aviso original"), warning.message],
                ]}
              />
            ) : null}
          </li>
        ))}
      </ul>
    </Section>
  );
}
