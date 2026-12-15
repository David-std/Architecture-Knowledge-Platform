import Link from "next/link";
import { isSuccessCode, resultMessage } from "../../../lib/settings";
import { decideClassification } from "./actions";

export interface ClassificationView {
  profile: { profileId: string; kinds: string[] };
  kinds: string[];
  status: "DECIDED" | "PROPOSED" | "UNKNOWN" | "WITHHELD" | "NOT_CLASSIFIED";
  proposal: {
    labels: Array<{
      kind: string;
      score: number;
      evidence?: {
        quote: string;
        start: number;
        end: number;
        /** Page of the original, resolved by the API from page markers. */
        page?: number;
        /** Where the passage's unit sits on that page, when extracted. */
        boxes?: Array<{ x: number; y: number; width: number; height: number }>;
      } | null;
    }>;
    model: string;
    language: string | null;
  } | null;
  decision: { kinds: string[]; note: string; decidedAt: string } | null;
  withheld?: {
    reason:
      | "SOURCE_LOCAL_ONLY"
      | "SOURCE_ORG_APPROVED"
      | "SOURCE_NO_PAID"
      | "PROFILE_RESIDENCY";
    model: string;
  } | null;
}

const STATUS: Record<ClassificationView["status"], string> = {
  DECIDED: "Decidido por un revisor",
  PROPOSED: "Propuesto, pendiente de revisión",
  UNKNOWN: "Ningún tipo del perfil encaja con suficiente confianza",
  WITHHELD: "No enviado al clasificador por la política de datos del documento",
  NOT_CLASSIFIED: "Sin clasificar",
};

const WITHHELD_REASON: Record<
  NonNullable<ClassificationView["withheld"]>["reason"],
  string
> = {
  SOURCE_LOCAL_ONLY:
    "el documento solo puede procesarse con modelos locales y el clasificador es externo",
  SOURCE_ORG_APPROVED:
    "el documento solo admite modelos aprobados por la organización y el clasificador es externo",
  SOURCE_NO_PAID:
    "el documento no admite proveedores de pago y el clasificador lo es",
  PROFILE_RESIDENCY:
    "el perfil de conocimiento exige un clasificador local para esta bóveda",
};

/**
 * The document's knowledge kinds from the vault's profile: the proposal with
 * its confidences, and a reviewer form. Kinds organize knowledge; they never
 * change its trust or review state.
 */
export function ClassificationPanel({
  sourceId,
  mediaType,
  view,
  result,
}: {
  sourceId: string;
  mediaType: string;
  view: ClassificationView;
  result: string | undefined;
}) {
  const message = resultMessage(result);
  const original =
    mediaType === "application/pdf"
      ? `/api/sources/${encodeURIComponent(sourceId)}/original`
      : null;
  const current = new Set(view.kinds);
  return (
    <section
      id="clasificacion"
      className="settings-section"
      aria-labelledby="clasificacion-title"
    >
      <h2 id="clasificacion-title">Tipo de conocimiento</h2>
      {message ? (
        <p
          role="status"
          className={
            isSuccessCode(result)
              ? "settings-result is-ok"
              : "settings-result is-error"
          }
        >
          {message}
        </p>
      ) : null}
      <dl className="settings-current">
        <dt>Estado</dt>
        <dd>{STATUS[view.status]}</dd>
        <dt>Tipos</dt>
        <dd>{view.kinds.length ? view.kinds.join(", ") : "—"}</dd>
        {view.proposal ? (
          <>
            <dt>Propuesta</dt>
            <dd>
              {view.proposal.labels.length
                ? view.proposal.labels
                    .map(
                      (label) =>
                        `${label.kind} ${Math.round(label.score * 100)} %`,
                    )
                    .join(" · ")
                : "ninguna etiqueta"}{" "}
              <span className="kb-channels">({view.proposal.model})</span>
            </dd>
            {view.proposal.labels.some((label) => label.evidence) ? (
              <>
                <dt>Evidencia</dt>
                <dd>
                  <ul className="classification-evidence">
                    {view.proposal.labels.map((label) =>
                      label.evidence ? (
                        <li key={label.kind}>
                          <strong>{label.kind}</strong>:{" "}
                          <q>{label.evidence.quote}</q>{" "}
                          <span className="kb-channels">
                            (caracteres {label.evidence.start}–
                            {label.evidence.end})
                          </span>
                          {original && label.evidence.page ? (
                            <>
                              {" "}
                              <a
                                href={`${original}#page=${label.evidence.page}`}
                                target="_blank"
                                rel="noopener"
                              >
                                Ver en el original, p. {label.evidence.page}
                              </a>
                              {label.evidence.boxes?.length ? (
                                <>
                                  {" · "}
                                  <a
                                    href={`/sources/${encodeURIComponent(sourceId)}?resaltar=${encodeURIComponent(`clasificacion-${label.kind}`)}#documento-original`}
                                  >
                                    Resaltar el pasaje en la página
                                  </a>
                                </>
                              ) : null}
                            </>
                          ) : null}
                        </li>
                      ) : (
                        <li key={label.kind}>
                          <strong>{label.kind}</strong>: sin pasaje verificado
                          en el texto
                        </li>
                      ),
                    )}
                  </ul>
                </dd>
              </>
            ) : null}
          </>
        ) : null}
        {view.withheld ? (
          <>
            <dt>Motivo</dt>
            <dd>
              {WITHHELD_REASON[view.withheld.reason]}{" "}
              <span className="kb-channels">({view.withheld.model})</span>
            </dd>
          </>
        ) : null}
        {view.decision ? (
          <>
            <dt>Nota del revisor</dt>
            <dd>{view.decision.note}</dd>
          </>
        ) : null}
      </dl>
      {view.status === "NOT_CLASSIFIED" ? (
        <p className="settings-help">
          La clasificación automática se activa asignando un modelo al rol
          Clasificador de documentos en{" "}
          <Link href="/admin/models">Administración · Modelos</Link>. También
          puedes elegir los tipos a mano.
        </p>
      ) : null}
      <form action={decideClassification} className="kb-override">
        <input type="hidden" name="sourceId" value={sourceId} />
        <fieldset className="classification-kinds">
          <legend>Tipos del perfil {view.profile.profileId}</legend>
          {view.profile.kinds.map((kind) => (
            <label key={kind}>
              <input
                type="checkbox"
                name="kinds"
                value={kind}
                defaultChecked={current.has(kind)}
              />
              {kind}
            </label>
          ))}
        </fieldset>
        <label>
          Nota del revisor
          <input
            name="note"
            required
            maxLength={500}
            placeholder="Por qué estos tipos"
          />
        </label>
        <button type="submit" className="settings-secondary">
          Guardar tipos
        </button>
      </form>
    </section>
  );
}
