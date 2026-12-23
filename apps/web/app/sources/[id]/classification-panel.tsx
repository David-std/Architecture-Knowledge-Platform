import { localized, t } from "../../../lib/i18n";
import Link from "next/link";
import {
  Notice,
  Section,
  Status,
  TechDetails,
  type Tone,
} from "../../components/ui";
import { documentTypeLabel } from "../../../lib/knowledge-words";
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

const STATUS: Record<
  ClassificationView["status"],
  [label: string, tone: Tone]
> = localized(() => ({
  DECIDED: [t("Decidido por un revisor"), "ok"],
  PROPOSED: [t("Propuesto, pendiente de revisión"), "attention"],
  UNKNOWN: [t("Ningún tipo encaja con suficiente confianza"), "quiet"],
  WITHHELD: [
    t("No se envió al clasificador por la política de datos del documento"),
    "quiet",
  ],
  NOT_CLASSIFIED: [t("Sin clasificar"), "quiet"],
}));

const WITHHELD_REASON: Record<
  NonNullable<ClassificationView["withheld"]>["reason"],
  string
> = localized(() => ({
  SOURCE_LOCAL_ONLY: t(
    "el documento solo puede procesarse con modelos locales y el clasificador es externo",
  ),
  SOURCE_ORG_APPROVED: t(
    "el documento solo admite modelos aprobados por la organización y el clasificador es externo",
  ),
  SOURCE_NO_PAID: t(
    "el documento no admite proveedores de pago y el clasificador lo es",
  ),
  PROFILE_RESIDENCY: t(
    "el perfil de conocimiento exige un clasificador local para esta base",
  ),
}));

/**
 * The document's knowledge kinds from the vault's profile: the proposal with
 * its confidences, and a reviewer form. Kinds organize knowledge; they never
 * change its trust or review state.
 */
export function ClassificationPanel({
  sourceId,
  mediaType,
  view,
  canCurate,
  result,
}: {
  sourceId: string;
  mediaType: string;
  view: ClassificationView;
  /** Whether this person may confirm or change the kinds. */
  canCurate: boolean;
  result: string | undefined;
}) {
  const message = resultMessage(result);
  const original =
    mediaType === "application/pdf"
      ? `/api/sources/${encodeURIComponent(sourceId)}/original`
      : null;
  const current = new Set(view.kinds);
  const [statusLabel, tone] = STATUS[view.status];
  const labels = view.proposal?.labels ?? [];
  return (
    <div id="clasificacion">
      <Section
        id="clasificacion-title"
        title={t("Tipo de conocimiento")}
        help={t(
          "Sirve para ordenar y encontrar el documento. No cambia si está aprobado ni la confianza que merece.",
        )}
      >
        {message ? (
          <Notice
            tone={isSuccessCode(result) ? "ok" : "critical"}
            role="status"
          >
            <p>{message}</p>
          </Notice>
        ) : null}
        <dl className="facts">
          <dt>{t("Estado")}</dt>
          <dd>
            <Status tone={tone}>{statusLabel}</Status>
          </dd>
          <dt>{t("Tipos")}</dt>
          <dd>
            {view.kinds.length
              ? view.kinds.map(documentTypeLabel).join(", ")
              : t("Ninguno todavía")}
          </dd>
          {view.proposal ? (
            <>
              <dt>{t("Propuesta automática")}</dt>
              <dd>
                {labels.length
                  ? labels
                      .map(
                        (label) =>
                          `${documentTypeLabel(label.kind)} ${Math.round(label.score * 100)} %`,
                      )
                      .join(", ")
                  : t("Ningún tipo")}
                {t(", con el modelo ")}
                {view.proposal.model}
              </dd>
            </>
          ) : null}
          {labels.map((label) => (
            <Evidence
              key={label.kind}
              label={label}
              sourceId={sourceId}
              original={original}
            />
          ))}
          {view.withheld ? (
            <>
              <dt>{t("Motivo")}</dt>
              <dd>
                {t("No se envió a ")}
                {view.withheld.model}
                {t(" porque")} {WITHHELD_REASON[view.withheld.reason]}.
              </dd>
            </>
          ) : null}
          {view.decision ? (
            <>
              <dt>{t("Nota del revisor")}</dt>
              <dd>{view.decision.note}</dd>
            </>
          ) : null}
        </dl>
        {view.status === "NOT_CLASSIFIED" ? (
          <p className="muted">
            {t(
              "Para que se propongan solos, asigna un modelo a la tarea Clasificador de documentos en",
            )}{" "}
            <Link href="/admin/models">{t("Modelos")}</Link>
            {t(". También puedes elegir los tipos a mano.")}
          </p>
        ) : null}
        {canCurate ? (
          <form action={decideClassification} className="kind-form">
            <input type="hidden" name="sourceId" value={sourceId} />
            <fieldset>
              <legend>{t("Elegir los tipos")}</legend>
              <div className="kind-options">
                {view.profile.kinds.map((kind) => (
                  <label key={kind}>
                    <input
                      type="checkbox"
                      name="kinds"
                      value={kind}
                      defaultChecked={current.has(kind)}
                    />
                    {documentTypeLabel(kind)}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="note-line">
              <label>
                {t("Nota del revisor")}
                <input
                  name="note"
                  required
                  maxLength={500}
                  placeholder={t("Por qué estos tipos")}
                />
              </label>
              <button type="submit">{t("Guardar tipos")}</button>
            </div>
          </form>
        ) : null}
        <TechDetails
          items={[
            [t("Perfil de la base"), view.profile.profileId],
            [t("Estado"), view.status],
            [t("Códigos de tipo"), view.kinds.join(", ")],
            [
              t("Tramos citados"),
              labels
                .flatMap((label) =>
                  label.evidence
                    ? [
                        t`${label.kind}: caracteres ${label.evidence.start} a ${label.evidence.end}`,
                      ]
                    : [],
                )
                .join("; "),
            ],
          ]}
        />
      </Section>
    </div>
  );
}

/** Why the model proposed one kind: its passage and where to read it. */
function Evidence({
  label,
  sourceId,
  original,
}: {
  label: NonNullable<ClassificationView["proposal"]>["labels"][number];
  sourceId: string;
  original: string | null;
}) {
  const { evidence } = label;
  return (
    <>
      <dt>
        {t("Por qué ")}
        {documentTypeLabel(label.kind)}
      </dt>
      <dd>
        {evidence ? (
          <>
            <q>{evidence.quote}</q>
            {original && evidence.page ? (
              <span className="row-meta">
                {evidence.boxes?.length ? (
                  <a
                    href={`/sources/${encodeURIComponent(sourceId)}?resaltar=${encodeURIComponent(`clasificacion-${label.kind}`)}#documento-original`}
                  >
                    {t("Resaltar el pasaje en la página")}
                  </a>
                ) : null}
                <a
                  href={`${original}#page=${evidence.page}`}
                  target="_blank"
                  rel="noopener"
                >
                  {t("Ver en el original, página ")}
                  {evidence.page}
                </a>
              </span>
            ) : null}
          </>
        ) : (
          t("Sin un pasaje comprobado en el texto.")
        )}
      </dd>
    </>
  );
}
