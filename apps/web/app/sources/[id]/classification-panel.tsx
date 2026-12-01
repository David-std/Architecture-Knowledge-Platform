import Link from "next/link";
import { isSuccessCode, resultMessage } from "../../../lib/settings";
import { decideClassification } from "./actions";

export interface ClassificationView {
  profile: { profileId: string; kinds: string[] };
  kinds: string[];
  status: "DECIDED" | "PROPOSED" | "UNKNOWN" | "NOT_CLASSIFIED";
  proposal: {
    labels: Array<{ kind: string; score: number }>;
    model: string;
    language: string | null;
  } | null;
  decision: { kinds: string[]; note: string; decidedAt: string } | null;
}

const STATUS: Record<ClassificationView["status"], string> = {
  DECIDED: "Decidido por un revisor",
  PROPOSED: "Propuesto, pendiente de revisión",
  UNKNOWN: "Ningún tipo del perfil encaja con suficiente confianza",
  NOT_CLASSIFIED: "Sin clasificar",
};

/**
 * The document's knowledge kinds from the vault's profile: the proposal with
 * its confidences, and a reviewer form. Kinds organize knowledge; they never
 * change its trust or review state.
 */
export function ClassificationPanel({
  sourceId,
  view,
  result,
}: {
  sourceId: string;
  view: ClassificationView;
  result: string | undefined;
}) {
  const message = resultMessage(result);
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
