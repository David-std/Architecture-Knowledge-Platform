import { t } from "../../../lib/i18n";
import { InBase } from "../../components/base-menu";
import { knownReferences } from "../../../lib/known-references";
import { DateField } from "../../components/date-field";
import { ListField } from "../../components/list-field";
import { Field } from "../../components/field";
import Link from "next/link";
import type { ReactNode } from "react";
import { Empty, PageHeader, Section, Status } from "../../components/ui";
import { akp, akpPage } from "../../../lib/api";
import { dateTimeLabel } from "../../../lib/labels";
import { principalNamer } from "../../../lib/people";
import {
  alternativeLabel,
  consultationLabel,
  decisionState,
  objectionLabel,
  positionLabel,
  reviewState,
} from "../../../lib/work-labels";
import { ActionResult } from "../action-result";
import { ContextNotice } from "../context-notice";
import {
  addAlternative,
  addObjection,
  captureDecision,
  decideAlternative,
  promoteDecision,
  requestConsultation,
  resolveObjection,
  respondConsultation,
  selectAlternative,
} from "../actions";
import { decisionReadiness } from "../decision-readiness";
import { Record, Records } from "../../work/records";
import { nextStep, selectionRequirements } from "../decision-requirements";

type Candidate = {
  id: string;
  sessionId: string;
  spaceId: string;
  vaultId: string;
  createdByPrincipalId: string;
  decisionAuthorityPrincipalId: string;
  title: string;
  problem: string;
  context: string;
  drivers: string[];
  qualityAttributes: string[];
  affectedRefs: string[];
  evidenceRefs: string[];
  consequences: string | null;
  followUpActions: string[];
  verificationPlan: string;
  verificationDueAt: string | null;
  decisionDeadline: string | null;
  effectiveFrom: string | null;
  effectiveUntil: string | null;
  status: string;
  selectedAlternativeId: string | null;
  capturedEventId: string | null;
  reviewId: string | null;
  reviewStatus: string | null;
  supersedesCandidateId: string | null;
  supersededByCandidateId: string | null;
  publishedRevision: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
};

type Alternative = {
  id: string;
  authorPrincipalId: string;
  origin: "HUMAN_SUBMITTED" | "AGENT_SUGGESTED";
  title: string;
  description: string;
  tradeoffs: string;
  evidenceRefs: string[];
  status: string;
  decidedByPrincipalId: string | null;
  decidedAt: string | null;
};

type Objection = {
  id: string;
  alternativeId: string | null;
  authorPrincipalId: string;
  statement: string;
  evidenceRefs: string[];
  status: string;
  resolution: string | null;
  resolvedByPrincipalId: string | null;
};

type Consultation = {
  id: string;
  requestedByPrincipalId: string;
  reviewerPrincipalId: string;
  question: string;
  status: string;
  position: string | null;
  response: string | null;
};

type DecisionSnapshot = {
  candidate: Candidate;
  affectedObjectRefIds: string[];
  alternatives: Alternative[];
  objections: Objection[];
  consultations: Consultation[];
};

type Principal = {
  id: string;
  kind: string;
  user_id: string | null;
  state: string;
  display_name?: string | null;
};

type SessionState = {
  session: {
    id: string;
    spaceId: string;
    vaultId: string;
    purpose: string;
    contextRevisionSetHash?: string | null;
  };
  principals: Principal[];
  contextRevision: {
    status: string;
    changedDimensions?: string[];
  };
};

type OperatorMe = {
  actor: {
    id: string;
    memberships: Array<{
      spaceId: string;
      pathPrefix: string | null;
      permissions: string[];
    }>;
  } | null;
};

function slug(value: string): string {
  return (
    value
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-|-$/gu, "")
      .slice(0, 80) || "architecture-decision"
  );
}

function promotionContent(
  candidate: Candidate,
  selected: Alternative | undefined,
  alternatives: readonly Alternative[],
): string {
  const others = alternatives.filter(({ id }) => id !== selected?.id);
  return [
    "---",
    `id: DECISION-${candidate.id.slice(0, 8).toUpperCase()}`,
    "type: decision",
    "status: proposed",
    "knowledge_layer: project",
    "---",
    `# ${candidate.title}`,
    "",
    `## ${t("Problema")}`,
    candidate.problem,
    "",
    `## ${t("Decisión")}`,
    selected
      ? `**${selected.title}**. ${selected.description}`
      : t("La alternativa elegida consta en la sesión de trabajo."),
    "",
    ...(others.length
      ? [
          `## ${t("Alternativas descartadas")}`,
          ...others.map(
            ({ title, description }) =>
              // Its next lines stay inside the point.
              `- **${title}**. ${description.replaceAll("\n", "\n  ")}`,
          ),
          "",
        ]
      : []),
    ...(candidate.consequences
      ? [`## ${t("Consecuencias")}`, candidate.consequences, ""]
      : []),
    `## ${t("Cómo se comprobará")}`,
    candidate.verificationPlan,
    "",
  ].join("\n");
}

function Bullets({ items, empty }: { items: string[]; empty: string }) {
  return items.length ? (
    <ul>
      {items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </ul>
  ) : (
    empty
  );
}

/** A form that is only opened when someone wants to add something. */
function AddForm({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="work-add">
      <summary>{label}</summary>
      {children}
    </details>
  );
}

export default async function DecisionPage({
  params,
  searchParams,
}: {
  params: Promise<{ decisionId: string }>;
  searchParams: Promise<{
    sessionId?: string;
    notice?: string;
    error?: string;
  }>;
}) {
  const { decisionId } = await params;
  const query = await searchParams;
  if (!query.sessionId) {
    return (
      <main>
        <PageHeader title={t("Abre la decisión desde su sesión")} />
        <Empty
          action={
            <Link className="button-primary" href="/decisions">
              {t("Ver decisiones")}
            </Link>
          }
        >
          {t(
            "Cada decisión pertenece a una sesión de trabajo y solo se muestra lo que esa sesión te permite ver.",
          )}
        </Empty>
      </main>
    );
  }

  const sessionId = query.sessionId;
  const [snapshot, state, me] = await Promise.all([
    akpPage<DecisionSnapshot>(
      `/v1/sessions/${encodeURIComponent(sessionId)}/decisions/${encodeURIComponent(decisionId)}`,
    ),
    akpPage<SessionState>(
      `/v1/sessions/${encodeURIComponent(sessionId)}/state`,
    ),
    akp<OperatorMe>("/v1/operator/me"),
  ]);
  const known = await knownReferences(state.session.vaultId);
  const { candidate, alternatives, objections, consultations } = snapshot;
  const readiness = decisionReadiness({
    candidateStatus: candidate.status,
    alternatives,
    objections,
    consultations,
    capturedEventId: candidate.capturedEventId,
    reviewId: candidate.reviewId,
  });
  const currentPrincipal = state.principals.find(
    (principal) =>
      principal.kind === "HUMAN" &&
      principal.state === "ACTIVE" &&
      principal.user_id === me.actor?.id,
  );
  const isAuthority =
    currentPrincipal?.id === candidate.decisionAuthorityPrincipalId;
  const membership = me.actor?.memberships.find(
    (item) => item.spaceId === candidate.spaceId,
  );
  const canPropose =
    membership?.pathPrefix === null &&
    membership.permissions.includes("knowledge:propose");
  const humanPrincipals = state.principals.filter(
    (principal) => principal.kind === "HUMAN" && principal.state === "ACTIVE",
  );
  const consultantOptions = humanPrincipals.filter(
    (principal) =>
      principal.id !== currentPrincipal?.id &&
      principal.id !== candidate.decisionAuthorityPrincipalId,
  );
  const selected = alternatives.find(
    (alternative) => alternative.id === candidate.selectedAlternativeId,
  );
  const defaultPath = `20-knowledge/generated/decision/${slug(candidate.title)}-${candidate.id.slice(0, 8)}.md`;

  const principalName = principalNamer(state.principals);
  const about = decisionState(candidate.status);
  const step = nextStep(candidate.status, readiness, candidate.capturedEventId);
  const decider = principalName(candidate.decisionAuthorityPrincipalId);
  const alternativeName = (id: string) =>
    alternatives.find((alternative) => alternative.id === id)?.title ??
    t`una alternativa que ya no aparece (id ${id})`;
  const hidden = (
    <>
      <input type="hidden" name="sessionId" value={sessionId} />
      <input type="hidden" name="decisionId" value={candidate.id} />
    </>
  );

  return (
    <main>
      <InBase id={state.session.vaultId} />
      <PageHeader
        title={candidate.title}
        description={about.meaning}
        state={
          <>
            <Status tone={about.tone}>{about.label}</Status>
            <span>
              {t("Decide ")}
              {decider}
              {isAuthority ? t(", eres tú") : ""}
            </span>
            <span>
              {t("Sesión:")}{" "}
              <Link href={`/decisions?sessionId=${sessionId}`}>
                {state.session.purpose}
              </Link>
            </span>
          </>
        }
        actions={
          candidate.reviewId ? (
            <Link className="button" href={`/reviews/${candidate.reviewId}`}>
              {t("Ver su revisión")}
            </Link>
          ) : null
        }
      />
      <ActionResult notice={query.notice} error={query.error} />
      <ContextNotice
        status={state.contextRevision.status}
        sessionId={sessionId}
        back={`/decisions/${candidate.id}?sessionId=${sessionId}`}
      />

      <div className="review-layout">
        <div className="review-change">
          {candidate.selectedAlternativeId ? (
            <Section id="decision-chosen" title={t("Lo que se eligió")}>
              <div className="work-text">
                <h3>{alternativeName(candidate.selectedAlternativeId)}</h3>
                {selected ? <p>{selected.description}</p> : null}
                <h3>{t("Consecuencias")}</h3>
                <p>{candidate.consequences ?? t("Sin indicar.")}</p>
                <h3>{t("Acciones de seguimiento")}</h3>
                <Bullets
                  items={candidate.followUpActions}
                  empty={t("No se anotó ninguna.")}
                />
                <p className="muted">
                  {candidate.effectiveFrom
                    ? t`Vigente desde el ${dateTimeLabel(candidate.effectiveFrom)}`
                    : t("Sin fecha de inicio")}
                  {candidate.effectiveUntil
                    ? t` hasta el ${dateTimeLabel(candidate.effectiveUntil)}.`
                    : t(" y sin fecha de fin.")}
                </p>
              </div>
            </Section>
          ) : null}

          <Section id="decision-problem" title={t("Problema")}>
            <div className="work-text">
              <p>{candidate.problem}</p>
              <h3>{t("Contexto")}</h3>
              <p>{candidate.context}</p>
              <h3>{t("Motivos que la impulsan")}</h3>
              <Bullets items={candidate.drivers} empty={t("Sin indicar.")} />
              <h3>{t("Atributos de calidad")}</h3>
              <Bullets
                items={candidate.qualityAttributes}
                empty={t("Sin indicar.")}
              />
              <h3>{t("Cómo se comprobará")}</h3>
              <p>{candidate.verificationPlan}</p>
            </div>
          </Section>

          <Section
            id="decision-alternatives"
            title={t`Alternativas (${alternatives.length})`}
            help={t(
              "Lo que sugiere un agente solo cuenta cuando la persona que decide lo marca como considerado. Una alternativa descartada no se puede volver a considerar.",
            )}
          >
            {alternatives.length ? (
              <div className="alternatives">
                {alternatives.map((alternative) => (
                  <article key={alternative.id}>
                    <p className="row-title">
                      {alternative.title}
                      <Status
                        tone={
                          alternative.status === "CONSIDERED"
                            ? "ok"
                            : alternative.status === "SUGGESTED"
                              ? "attention"
                              : "quiet"
                        }
                      >
                        {alternative.id === candidate.selectedAlternativeId
                          ? t("Elegida")
                          : alternativeLabel(alternative.status)}
                      </Status>
                    </p>
                    <p>{alternative.description}</p>
                    <p>
                      <strong>{t("Ventajas e inconvenientes:")}</strong>{" "}
                      {alternative.tradeoffs}
                    </p>
                    <p className="row-meta">
                      <span>
                        {alternative.origin === "AGENT_SUGGESTED"
                          ? t`La sugirió un agente: ${principalName(alternative.authorPrincipalId)}`
                          : t`La propuso ${principalName(alternative.authorPrincipalId)}`}
                      </span>
                      {alternative.decidedByPrincipalId ? (
                        <span>
                          {t("Valorada por")}{" "}
                          {principalName(alternative.decidedByPrincipalId)}
                          {alternative.decidedAt
                            ? t` el ${dateTimeLabel(alternative.decidedAt)}`
                            : ""}
                        </span>
                      ) : null}
                    </p>
                    <p className="work-evidence">
                      {t("Evidencia:")}{" "}
                      {alternative.evidenceRefs.length ? (
                        <code>{alternative.evidenceRefs.join(", ")}</code>
                      ) : (
                        t("ninguna")
                      )}
                    </p>
                    {isAuthority &&
                    readiness.editable &&
                    alternative.status !== "REJECTED" ? (
                      <form action={decideAlternative} className="work-choice">
                        {hidden}
                        <input
                          type="hidden"
                          name="alternativeId"
                          value={alternative.id}
                        />
                        <div className="actions">
                          <button
                            type="submit"
                            name="decision"
                            value="CONSIDER"
                            aria-label={t`Considerar: ${alternative.title}`}
                          >
                            {t("Considerar")}
                          </button>
                          <button
                            type="submit"
                            name="decision"
                            value="REJECT"
                            aria-label={t`Descartar: ${alternative.title}`}
                          >
                            {t("Descartar")}
                          </button>
                        </div>
                      </form>
                    ) : null}
                  </article>
                ))}
              </div>
            ) : (
              <Empty>
                {t(
                  "Todavía no hay alternativas. Para elegir hacen falta al menos dos consideradas.",
                )}
              </Empty>
            )}
            {readiness.editable ? (
              <AddForm label={t("Añadir alternativa")}>
                <form action={addAlternative} className="work-form">
                  {hidden}
                  <Field label={t("Título")}>
                    <input name="title" required />
                  </Field>
                  <Field label={t("Descripción")}>
                    <textarea name="description" required />
                  </Field>
                  <Field label={t("Ventajas e inconvenientes")}>
                    <textarea name="tradeoffs" required />
                  </Field>
                  <ListField
                    name="evidenceRefs"
                    label={t("Evidencia")}
                    placeholder={t("Busca o pega un enlace")}
                    known={known}
                  />
                  <button type="submit">{t("Añadir alternativa")}</button>
                </form>
              </AddForm>
            ) : null}
          </Section>
        </div>

        <aside
          className="review-decision"
          aria-label={t("Siguiente paso y datos")}
        >
          <Section id="decision-next" title={t("Siguiente paso")}>
            <p className="section">
              {step || t("No queda ningún paso en esta página.")}
            </p>
            {readiness.editable ? (
              <>
                <p className="work-list-title">
                  {t("Para poder elegir hace falta:")}
                </p>
                <ul className="work-requirements">
                  {selectionRequirements(readiness).map((requirement) => (
                    <li key={requirement.text}>
                      <Status tone={requirement.met ? "ok" : "attention"}>
                        {requirement.met ? t("Cumplido") : t("Falta")}
                      </Status>
                      <span>{requirement.text}</span>
                    </li>
                  ))}
                </ul>
                {isAuthority ? null : (
                  <p className="muted">
                    {t("Solo ")}
                    {decider}
                    {t(" puede elegir.")}
                  </p>
                )}
              </>
            ) : null}
            {isAuthority && readiness.selectionReady ? (
              <form action={selectAlternative} className="work-form">
                {hidden}
                <Field label={t("Alternativa elegida")}>
                  <select name="alternativeId" required>
                    {alternatives
                      .filter(
                        (alternative) => alternative.status === "CONSIDERED",
                      )
                      .map((alternative) => (
                        <option key={alternative.id} value={alternative.id}>
                          {alternative.title}
                        </option>
                      ))}
                  </select>
                </Field>
                <Field label={t("Consecuencias")}>
                  <textarea name="consequences" required />
                </Field>
                <ListField
                  name="followUpActions"
                  label={t("Qué hacer después")}
                  placeholder={t("Una acción")}
                />
                <DateField
                  label={t("Vale desde")}
                  empty={t("Al publicarse")}
                  name="effectiveFrom"
                  time="start"
                />
                <DateField
                  label={t("Vale hasta")}
                  empty={t("Sin fin")}
                  name="effectiveUntil"
                  time="end"
                />
                <button type="submit" className="button-primary">
                  {t("Elegir y preparar revisión")}
                </button>
              </form>
            ) : null}
            {readiness.captureReady && !candidate.capturedEventId ? (
              <form action={captureDecision} className="work-form">
                {hidden}
                <p className="work-hint">{t("No la publica todavía.")}</p>
                <button type="submit" className="button-primary">
                  {t("Guardar como evidencia")}
                </button>
              </form>
            ) : null}
            {candidate.reviewId ? (
              <p>
                {t("Ya está en")}{" "}
                <Link href={`/reviews/${candidate.reviewId}`}>
                  {t("su revisión")}
                </Link>
                {candidate.reviewStatus
                  ? `: ${reviewState(candidate.reviewStatus).label.toLowerCase()}.`
                  : "."}
              </p>
            ) : readiness.promotionReady && !canPropose ? (
              <p className="muted">
                {t(
                  "Para enviarla necesitas permiso para proponer cambios en toda la base.",
                )}
              </p>
            ) : null}
          </Section>

          <Section id="decision-facts" title={t("Datos")}>
            <dl className="side-facts">
              <dt>{t("Decidir antes de")}</dt>
              <dd>
                {candidate.decisionDeadline
                  ? dateTimeLabel(candidate.decisionDeadline)
                  : t("Sin fecha")}
              </dd>
              <dt>{t("Comprobar antes de")}</dt>
              <dd>
                {candidate.verificationDueAt
                  ? dateTimeLabel(candidate.verificationDueAt)
                  : t("Sin fecha")}
              </dd>
              <dt>{t("Guardada como evidencia")}</dt>
              <dd>{candidate.capturedEventId ? t("Sí") : t("Todavía no")}</dd>
              <dt>{t("Trabajo afectado")}</dt>
              <dd>
                {snapshot.affectedObjectRefIds.length
                  ? snapshot.affectedObjectRefIds.map((objectRefId, index) => (
                      <span key={objectRefId}>
                        {index ? ", " : ""}
                        <Link
                          href={`/work/${objectRefId}?sessionId=${sessionId}`}
                        >
                          {t("elemento ")}
                          {index + 1}
                        </Link>
                      </span>
                    ))
                  : t("Ninguno vinculado")}
              </dd>
              <dt>{t("Creada")}</dt>
              <dd>
                {dateTimeLabel(candidate.createdAt)}
                {t(", por")} {principalName(candidate.createdByPrincipalId)}
              </dd>
              <dt>{t("Actualizada")}</dt>
              <dd>{dateTimeLabel(candidate.updatedAt)}</dd>
            </dl>
          </Section>
        </aside>

        <div className="review-more">
          <Section
            id="decision-consultations"
            title={t`Consultas (${consultations.length})`}
            help={t("Opiniones pedidas a personas que no deciden.")}
          >
            {consultations.length ? (
              consultations.map((consultation) => (
                <article className="work-item" key={consultation.id}>
                  <p className="row-title">
                    {consultation.question}
                    <Status
                      tone={
                        consultation.status === "REQUESTED"
                          ? "attention"
                          : consultation.status === "RESPONDED"
                            ? "ok"
                            : "quiet"
                      }
                    >
                      {consultationLabel(consultation.status)}
                    </Status>
                  </p>
                  <p className="row-meta">
                    <span>
                      {t("Preguntada a")}{" "}
                      {principalName(consultation.reviewerPrincipalId)}
                    </span>
                    <span>
                      {t("La pidió")}{" "}
                      {principalName(consultation.requestedByPrincipalId)}
                    </span>
                  </p>
                  {consultation.response ? (
                    <p>
                      {consultation.position ? (
                        <strong>
                          {positionLabel(consultation.position)}:{" "}
                        </strong>
                      ) : null}
                      {consultation.response}
                    </p>
                  ) : null}
                  {consultation.status === "REQUESTED" &&
                  consultation.reviewerPrincipalId === currentPrincipal?.id ? (
                    <form action={respondConsultation} className="work-form">
                      {hidden}
                      <input
                        type="hidden"
                        name="consultationId"
                        value={consultation.id}
                      />
                      <Field label={t("Postura")}>
                        <select name="position" required>
                          <option value="SUPPORT">{t("A favor")}</option>
                          <option value="OPPOSE">{t("En contra")}</option>
                          <option value="NEUTRAL">{t("Neutral")}</option>
                        </select>
                      </Field>
                      <Field label={t("Respuesta")}>
                        <textarea name="response" required />
                      </Field>
                      <button type="submit">{t("Responder")}</button>
                    </form>
                  ) : null}
                </article>
              ))
            ) : (
              <p className="muted">{t("No se ha pedido ninguna consulta.")}</p>
            )}
            {readiness.editable && consultantOptions.length ? (
              <AddForm label={t("Pedir consulta")}>
                <form action={requestConsultation} className="work-form">
                  {hidden}
                  <Field label={t("Persona a consultar")}>
                    <select name="reviewerPrincipalId" required>
                      {consultantOptions.map((principal) => (
                        <option key={principal.id} value={principal.id}>
                          {principalName(principal.id)}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label={t("Pregunta")}>
                    <textarea name="question" required />
                  </Field>
                  <button type="submit">{t("Pedir consulta")}</button>
                </form>
              </AddForm>
            ) : readiness.editable ? (
              <p className="muted">
                {t(
                  "No hay nadie más en la sesión a quien consultar. Hace falta una persona distinta de ti y de quien decide.",
                )}{" "}
                <Link href={`/sessions/${sessionId}#session-people`}>
                  {t("Añadir a una persona")}
                </Link>
              </p>
            ) : null}
          </Section>

          <Section
            id="decision-objections"
            title={t`Objeciones (${objections.length})`}
            help={t("Mientras haya una abierta no se puede elegir.")}
          >
            {objections.length ? (
              objections.map((objection) => (
                <article className="work-item" key={objection.id}>
                  <p className="row-title">
                    {objection.statement}
                    <Status
                      tone={objection.status === "OPEN" ? "attention" : "quiet"}
                    >
                      {objectionLabel(objection.status)}
                    </Status>
                  </p>
                  <p className="row-meta">
                    <span>
                      {objection.alternativeId
                        ? t`Sobre ${alternativeName(objection.alternativeId)}`
                        : t("Sobre la decisión completa")}
                    </span>
                    <span>{principalName(objection.authorPrincipalId)}</span>
                  </p>
                  {objection.resolution ? (
                    <p>
                      <strong>{t("Resolución:")}</strong> {objection.resolution}
                      {objection.resolvedByPrincipalId
                        ? ` (${principalName(objection.resolvedByPrincipalId)})`
                        : ""}
                    </p>
                  ) : null}
                  <p className="work-evidence">
                    {t("Evidencia:")}{" "}
                    {objection.evidenceRefs.length ? (
                      <code>{objection.evidenceRefs.join(", ")}</code>
                    ) : (
                      t("ninguna")
                    )}
                  </p>
                  {isAuthority &&
                  readiness.editable &&
                  objection.status === "OPEN" ? (
                    <form action={resolveObjection} className="work-form">
                      {hidden}
                      <input
                        type="hidden"
                        name="objectionId"
                        value={objection.id}
                      />
                      <Field label={t("Resolución")}>
                        <textarea name="resolution" required />
                      </Field>
                      <button type="submit">{t("Resolver objeción")}</button>
                    </form>
                  ) : null}
                </article>
              ))
            ) : (
              <p className="muted">{t("No hay objeciones.")}</p>
            )}
            {readiness.editable ? (
              <AddForm label={t("Añadir objeción")}>
                <form action={addObjection} className="work-form">
                  {hidden}
                  <Field label={t("Sobre qué")}>
                    <select name="alternativeId" defaultValue="">
                      <option value="">{t("La decisión completa")}</option>
                      {alternatives.map((alternative) => (
                        <option key={alternative.id} value={alternative.id}>
                          {alternative.title}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label={t("Objeción")}>
                    <textarea name="statement" required />
                  </Field>
                  <ListField
                    name="evidenceRefs"
                    label={t("Evidencia")}
                    placeholder={t("Busca o pega un enlace")}
                    known={known}
                  />
                  <button type="submit">{t("Añadir objeción")}</button>
                </form>
              </AddForm>
            ) : null}
          </Section>
        </div>
      </div>

      {readiness.promotionReady && canPropose ? (
        <Section
          id="decision-send"
          title={t("Enviar a revisión")}
          help={t(
            "Crea una revisión con este documento. No aprueba ni publica nada.",
          )}
        >
          <form action={promoteDecision} className="work-form is-wide">
            {hidden}
            <input
              type="hidden"
              name="capturedEventId"
              value={candidate.capturedEventId ?? ""}
            />
            <Field label={t("Resumen")}>
              <input
                name="summary"
                required
                defaultValue={t`Decisión: ${candidate.title}`}
              />
            </Field>
            <Field label={t("Ruta del documento en la base de conocimiento")}>
              <input name="path" required defaultValue={defaultPath} />
            </Field>
            <Field label={t("Contenido propuesto")}>
              <textarea
                name="content"
                required
                defaultValue={promotionContent(
                  candidate,
                  selected,
                  snapshot.alternatives,
                )}
                rows={18}
              />
            </Field>
            <Field label={t("Motivo")}>
              <textarea
                name="reason"
                required
                defaultValue={t(
                  "Se acordó en una sesión de trabajo, con consulta y sin objeciones abiertas.",
                )}
              />
            </Field>
            <button type="submit" className="button-primary">
              {t("Crear revisión")}
            </button>
          </form>
        </Section>
      ) : null}
      <Records>
        <Record
          title={t("Decisión")}
          items={[
            [t("Decisión"), candidate.id],
            [t("Versión de la decisión"), String(candidate.version)],
            [
              t("Identidad de quien decide"),
              candidate.decisionAuthorityPrincipalId,
            ],
            [t("Referencias afectadas"), candidate.affectedRefs.join(", ")],
            [t("Evidencia"), candidate.evidenceRefs.join(", ")],
            [
              t("Elementos de trabajo"),
              snapshot.affectedObjectRefIds.join(", "),
            ],
            [t("Movimiento de evidencia"), candidate.capturedEventId],
            [t("Revisión"), candidate.reviewId],
            [t("Versión publicada"), candidate.publishedRevision],
            [t("Sustituye a"), candidate.supersedesCandidateId],
            [t("Sustituida por"), candidate.supersededByCandidateId],
            [
              t("Versión del conocimiento"),
              state.session.contextRevisionSetHash,
            ],
          ]}
        />
        <Record
          title={t("Alternativas, consultas y objeciones")}
          items={[
            ...alternatives.map((item): [string, string] => [
              t`Alternativa: ${item.title}`,
              item.id,
            ]),
            ...consultations.map((item): [string, string] => [
              t`Consulta: ${item.question}`,
              item.id,
            ]),
            ...objections.map((item): [string, string] => [
              t`Objeción: ${item.statement}`,
              item.id,
            ]),
          ]}
        />
        <Record
          title={t("Personas")}
          items={state.principals.map((principal) => [
            principalName(principal.id),
            principal.id,
          ])}
        />
      </Records>
    </main>
  );
}
