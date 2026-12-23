import { t } from "../../lib/i18n";
import Link from "next/link";
import { Status } from "../components/ui";
import { akpOptional } from "../../lib/api";
import { dateTimeLabel } from "../../lib/labels";
import {
  alternativeLabel,
  decisionState,
  quantity,
  reviewState,
} from "../../lib/work-labels";
import { decisionReadiness } from "./decision-readiness";
import { nextStep } from "./decision-requirements";

interface Snapshot {
  candidate: {
    problem: string;
    status: string;
    selectedAlternativeId: string | null;
    capturedEventId: string | null;
    reviewId: string | null;
    decisionDeadline: string | null;
  };
  alternatives: Array<{ id: string; title: string; status: string }>;
  objections: Array<{ status: string }>;
  consultations: Array<{ status: string }>;
}

/** What a decision is about and what it needs, beside the list. */
export async function DecisionPreview({
  sessionId,
  decision,
  principalName,
  href,
}: {
  sessionId: string;
  decision: {
    id: string;
    title: string;
    status: string;
    decisionAuthorityPrincipalId: string;
    reviewId?: string | null;
    reviewStatus?: string | null;
    updatedAt: string;
  };
  principalName: (id: string) => string;
  href: string;
}) {
  const snapshot = await akpOptional<Snapshot>(
    `/v1/sessions/${encodeURIComponent(sessionId)}/decisions/${encodeURIComponent(decision.id)}`,
  );
  const about = decisionState(decision.status);
  const readiness = snapshot
    ? decisionReadiness({
        candidateStatus: snapshot.candidate.status,
        alternatives: snapshot.alternatives,
        objections: snapshot.objections,
        consultations: snapshot.consultations,
        capturedEventId: snapshot.candidate.capturedEventId,
        reviewId: snapshot.candidate.reviewId,
      })
    : null;
  const step =
    snapshot && readiness
      ? nextStep(
          snapshot.candidate.status,
          readiness,
          snapshot.candidate.capturedEventId,
        )
      : "";
  return (
    <section className="split-view" aria-labelledby="preview-title">
      <div className="split-view-head">
        <div>
          <h2 id="preview-title">{decision.title}</h2>
          <p>{about.meaning}</p>
        </div>
        <Link className="button-primary" href={href}>
          {t("Abrir")}
        </Link>
      </div>
      <dl className="split-facts">
        <div>
          <dt>{t("Estado")}</dt>
          <dd>
            <Status tone={about.tone}>{about.label}</Status>
          </dd>
        </div>
        <div>
          <dt>{t("Decide")}</dt>
          <dd>{principalName(decision.decisionAuthorityPrincipalId)}</dd>
        </div>
        {snapshot?.candidate.decisionDeadline ? (
          <div>
            <dt>{t("Decidir antes de")}</dt>
            <dd>{dateTimeLabel(snapshot.candidate.decisionDeadline)}</dd>
          </div>
        ) : null}
        <div>
          <dt>{t("Actualizada")}</dt>
          <dd>{dateTimeLabel(decision.updatedAt)}</dd>
        </div>
        {decision.reviewId ? (
          <div>
            <dt>{t("Revisión")}</dt>
            <dd>
              <Link href={`/reviews/${decision.reviewId}`}>
                {decision.reviewStatus
                  ? reviewState(decision.reviewStatus).label
                  : t("Ver su revisión")}
              </Link>
            </dd>
          </div>
        ) : null}
      </dl>
      {snapshot && readiness ? (
        <>
          {step ? (
            <>
              <h3>{t("Siguiente paso")}</h3>
              <p>{step}</p>
            </>
          ) : null}
          <h3>{t("Problema")}</h3>
          <blockquote className="excerpt">
            <p>{snapshot.candidate.problem}</p>
          </blockquote>
          <h3>
            {quantity(
              snapshot.alternatives.length,
              t("alternativa"),
              t("alternativas"),
            )}
          </h3>
          {snapshot.alternatives.length ? (
            <ul className="findings">
              {snapshot.alternatives.map((alternative) => (
                <li className="is-line" key={alternative.id}>
                  {alternative.title}
                  <span>
                    {alternative.id === snapshot.candidate.selectedAlternativeId
                      ? t("Elegida")
                      : alternativeLabel(alternative.status)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p>{t("Todavía no hay ninguna.")}</p>
          )}
          <p className="muted">
            {quantity(
              readiness.respondedConsultations,
              t("consulta respondida"),
              t("consultas respondidas"),
            )}{" "}
            y{" "}
            {quantity(
              readiness.openObjections,
              t("objeción abierta"),
              t("objeciones abiertas"),
            )}
            .
          </p>
        </>
      ) : (
        <p>
          {t("No se pudo leer el contenido. Ábrela para volver a intentarlo.")}
        </p>
      )}
    </section>
  );
}
