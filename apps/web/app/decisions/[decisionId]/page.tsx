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
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-|-$/gu, "")
      .slice(0, 80) || "architecture-decision"
  );
}

function promotionContent(
  candidate: Candidate,
  selected: Alternative | undefined,
): string {
  return [
    "---",
    `id: DECISION-${candidate.id.slice(0, 8).toUpperCase()}`,
    "type: decision",
    "status: proposed",
    "knowledge_layer: project",
    "---",
    `# ${candidate.title}`,
    "",
    "## Problem",
    candidate.problem,
    "",
    "## Decision",
    selected?.description ??
      "Selected alternative recorded in governed evidence.",
    "",
    "## Consequences",
    candidate.consequences ?? "See captured decision evidence.",
    "",
    "## Verification",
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
        <PageHeader title="Abre la decisión desde su sesión" />
        <Empty
          action={
            <Link className="button-primary" href="/decisions">
              Ver decisiones
            </Link>
          }
        >
          Cada decisión pertenece a una sesión de trabajo y solo se muestra lo
          que esa sesión te permite ver.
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
    `una alternativa que ya no aparece (id ${id})`;
  const hidden = (
    <>
      <input type="hidden" name="sessionId" value={sessionId} />
      <input type="hidden" name="decisionId" value={candidate.id} />
    </>
  );

  return (
    <main>
      <PageHeader
        title={candidate.title}
        description={about.meaning}
        state={
          <>
            <Status tone={about.tone}>{about.label}</Status>
            <span>
              Decide {decider}
              {isAuthority ? ", eres tú" : ""}
            </span>
            <span>
              Sesión:{" "}
              <Link href={`/decisions?sessionId=${sessionId}`}>
                {state.session.purpose}
              </Link>
            </span>
          </>
        }
        actions={
          candidate.reviewId ? (
            <Link className="button" href={`/reviews/${candidate.reviewId}`}>
              Ver su revisión
            </Link>
          ) : null
        }
      />
      <ActionResult notice={query.notice} error={query.error} />
      <ContextNotice status={state.contextRevision.status} />

      <div className="review-layout">
        <div className="review-change">
          {candidate.selectedAlternativeId ? (
            <Section id="decision-chosen" title="Lo que se eligió">
              <div className="work-text">
                <h3>{alternativeName(candidate.selectedAlternativeId)}</h3>
                {selected ? <p>{selected.description}</p> : null}
                <h3>Consecuencias</h3>
                <p>{candidate.consequences ?? "Sin indicar."}</p>
                <h3>Acciones de seguimiento</h3>
                <Bullets
                  items={candidate.followUpActions}
                  empty="No se anotó ninguna."
                />
                <p className="muted">
                  {candidate.effectiveFrom
                    ? `Vigente desde el ${dateTimeLabel(candidate.effectiveFrom)}`
                    : "Sin fecha de inicio"}
                  {candidate.effectiveUntil
                    ? ` hasta el ${dateTimeLabel(candidate.effectiveUntil)}.`
                    : " y sin fecha de fin."}
                </p>
              </div>
            </Section>
          ) : null}

          <Section id="decision-problem" title="Problema">
            <div className="work-text">
              <p>{candidate.problem}</p>
              <h3>Contexto</h3>
              <p>{candidate.context}</p>
              <h3>Motivos que la impulsan</h3>
              <Bullets items={candidate.drivers} empty="Sin indicar." />
              <h3>Atributos de calidad</h3>
              <Bullets
                items={candidate.qualityAttributes}
                empty="Sin indicar."
              />
              <h3>Cómo se comprobará</h3>
              <p>{candidate.verificationPlan}</p>
            </div>
          </Section>

          <Section
            id="decision-alternatives"
            title={`Alternativas (${alternatives.length})`}
            description="Lo que sugiere un agente solo cuenta cuando la persona que decide lo marca como considerado. Una alternativa descartada no se puede volver a considerar."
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
                          ? "Elegida"
                          : alternativeLabel(alternative.status)}
                      </Status>
                    </p>
                    <p>{alternative.description}</p>
                    <p>
                      <strong>Ventajas e inconvenientes:</strong>{" "}
                      {alternative.tradeoffs}
                    </p>
                    <p className="row-meta">
                      <span>
                        {alternative.origin === "AGENT_SUGGESTED"
                          ? `La sugirió un agente: ${principalName(alternative.authorPrincipalId)}`
                          : `La propuso ${principalName(alternative.authorPrincipalId)}`}
                      </span>
                      {alternative.decidedByPrincipalId ? (
                        <span>
                          Valorada por{" "}
                          {principalName(alternative.decidedByPrincipalId)}
                          {alternative.decidedAt
                            ? ` el ${dateTimeLabel(alternative.decidedAt)}`
                            : ""}
                        </span>
                      ) : null}
                    </p>
                    <p className="work-evidence">
                      Evidencia:{" "}
                      {alternative.evidenceRefs.length ? (
                        <code>{alternative.evidenceRefs.join(", ")}</code>
                      ) : (
                        "ninguna"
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
                            aria-label={`Considerar: ${alternative.title}`}
                          >
                            Considerar
                          </button>
                          <button
                            type="submit"
                            name="decision"
                            value="REJECT"
                            aria-label={`Descartar: ${alternative.title}`}
                          >
                            Descartar
                          </button>
                        </div>
                      </form>
                    ) : null}
                  </article>
                ))}
              </div>
            ) : (
              <Empty>
                Todavía no hay alternativas. Para elegir hacen falta al menos
                dos consideradas.
              </Empty>
            )}
            {readiness.editable ? (
              <AddForm label="Añadir alternativa">
                <form action={addAlternative} className="work-form">
                  {hidden}
                  <label>
                    Título
                    <input name="title" required />
                  </label>
                  <label>
                    Descripción
                    <textarea name="description" required />
                  </label>
                  <label>
                    Ventajas e inconvenientes
                    <textarea name="tradeoffs" required />
                  </label>
                  <label>
                    Evidencia (una referencia por línea, opcional)
                    <textarea name="evidenceRefs" />
                  </label>
                  <button type="submit">Añadir alternativa</button>
                </form>
              </AddForm>
            ) : null}
          </Section>
        </div>

        <aside className="review-decision" aria-label="Siguiente paso y datos">
          <Section id="decision-next" title="Siguiente paso">
            <p className="section-body">
              {step || "No queda ningún paso en esta página."}
            </p>
            {readiness.editable ? (
              <>
                <p className="work-list-title">Para poder elegir hace falta:</p>
                <ul className="work-requirements">
                  {selectionRequirements(readiness).map((requirement) => (
                    <li key={requirement.text}>
                      <Status tone={requirement.met ? "ok" : "attention"}>
                        {requirement.met ? "Cumplido" : "Falta"}
                      </Status>
                      <span>{requirement.text}</span>
                    </li>
                  ))}
                </ul>
                {isAuthority ? null : (
                  <p className="muted">Solo {decider} puede elegir.</p>
                )}
              </>
            ) : null}
            {isAuthority && readiness.selectionReady ? (
              <form action={selectAlternative} className="work-form">
                {hidden}
                <label>
                  Alternativa elegida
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
                </label>
                <label>
                  Consecuencias
                  <textarea name="consequences" required />
                </label>
                <label>
                  Acciones de seguimiento (una por línea, opcional)
                  <textarea name="followUpActions" />
                </label>
                <label>
                  Vigente desde (opcional)
                  <input
                    name="effectiveFrom"
                    placeholder="2026-10-01T00:00:00Z"
                    aria-describedby="effective-hint"
                  />
                </label>
                <label>
                  Vigente hasta (opcional)
                  <input
                    name="effectiveUntil"
                    placeholder="2027-10-01T00:00:00Z"
                    aria-describedby="effective-hint"
                  />
                </label>
                <p className="work-hint" id="effective-hint">
                  Fechas en hora UTC, como en el ejemplo.
                </p>
                <button type="submit" className="button-primary">
                  Elegir y preparar revisión
                </button>
              </form>
            ) : null}
            {readiness.captureReady && !candidate.capturedEventId ? (
              <form action={captureDecision} className="work-form">
                {hidden}
                <p className="work-hint">
                  Guarda la decisión tal como está como evidencia de la sesión.
                  No la publica como conocimiento aprobado.
                </p>
                <button type="submit" className="button-primary">
                  Guardar como evidencia
                </button>
              </form>
            ) : null}
            {candidate.reviewId ? (
              <p>
                Ya está en{" "}
                <Link href={`/reviews/${candidate.reviewId}`}>su revisión</Link>
                {candidate.reviewStatus
                  ? `: ${reviewState(candidate.reviewStatus).label.toLowerCase()}.`
                  : "."}
              </p>
            ) : readiness.promotionReady && !canPropose ? (
              <p className="muted">
                Para enviarla necesitas permiso para proponer conocimiento en
                toda la base.
              </p>
            ) : null}
          </Section>

          <Section id="decision-facts" title="Datos">
            <dl className="side-facts">
              <dt>Decidir antes de</dt>
              <dd>
                {candidate.decisionDeadline
                  ? dateTimeLabel(candidate.decisionDeadline)
                  : "Sin fecha"}
              </dd>
              <dt>Comprobar antes de</dt>
              <dd>
                {candidate.verificationDueAt
                  ? dateTimeLabel(candidate.verificationDueAt)
                  : "Sin fecha"}
              </dd>
              <dt>Guardada como evidencia</dt>
              <dd>{candidate.capturedEventId ? "Sí" : "Todavía no"}</dd>
              <dt>Trabajo afectado</dt>
              <dd>
                {snapshot.affectedObjectRefIds.length
                  ? snapshot.affectedObjectRefIds.map((objectRefId, index) => (
                      <span key={objectRefId}>
                        {index ? ", " : ""}
                        <Link
                          href={`/work/${objectRefId}?sessionId=${sessionId}`}
                        >
                          elemento {index + 1}
                        </Link>
                      </span>
                    ))
                  : "Ninguno vinculado"}
              </dd>
              <dt>Creada</dt>
              <dd>
                {dateTimeLabel(candidate.createdAt)}, por{" "}
                {principalName(candidate.createdByPrincipalId)}
              </dd>
              <dt>Actualizada</dt>
              <dd>{dateTimeLabel(candidate.updatedAt)}</dd>
            </dl>
          </Section>
        </aside>

        <div className="review-more">
          <Section
            id="decision-consultations"
            title={`Consultas (${consultations.length})`}
            description="Opiniones pedidas a personas que no deciden."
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
                      Preguntada a{" "}
                      {principalName(consultation.reviewerPrincipalId)}
                    </span>
                    <span>
                      La pidió{" "}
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
                      <label>
                        Postura
                        <select name="position" required>
                          <option value="SUPPORT">A favor</option>
                          <option value="OPPOSE">En contra</option>
                          <option value="NEUTRAL">Neutral</option>
                        </select>
                      </label>
                      <label>
                        Respuesta
                        <textarea name="response" required />
                      </label>
                      <button type="submit">Responder</button>
                    </form>
                  ) : null}
                </article>
              ))
            ) : (
              <p className="session-empty">No se ha pedido ninguna consulta.</p>
            )}
            {readiness.editable && consultantOptions.length ? (
              <AddForm label="Pedir consulta">
                <form action={requestConsultation} className="work-form">
                  {hidden}
                  <label>
                    Persona a consultar
                    <select name="reviewerPrincipalId" required>
                      {consultantOptions.map((principal) => (
                        <option key={principal.id} value={principal.id}>
                          {principalName(principal.id)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Pregunta
                    <textarea name="question" required />
                  </label>
                  <button type="submit">Pedir consulta</button>
                </form>
              </AddForm>
            ) : readiness.editable ? (
              <p className="muted">
                No hay nadie más en la sesión a quien consultar. Hace falta una
                persona distinta de ti y de quien decide.
              </p>
            ) : null}
          </Section>

          <Section
            id="decision-objections"
            title={`Objeciones (${objections.length})`}
            description="Mientras haya una abierta no se puede elegir."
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
                        ? `Sobre ${alternativeName(objection.alternativeId)}`
                        : "Sobre la decisión completa"}
                    </span>
                    <span>{principalName(objection.authorPrincipalId)}</span>
                  </p>
                  {objection.resolution ? (
                    <p>
                      <strong>Resolución:</strong> {objection.resolution}
                      {objection.resolvedByPrincipalId
                        ? ` (${principalName(objection.resolvedByPrincipalId)})`
                        : ""}
                    </p>
                  ) : null}
                  <p className="work-evidence">
                    Evidencia:{" "}
                    {objection.evidenceRefs.length ? (
                      <code>{objection.evidenceRefs.join(", ")}</code>
                    ) : (
                      "ninguna"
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
                      <label>
                        Resolución
                        <textarea name="resolution" required />
                      </label>
                      <button type="submit">Resolver objeción</button>
                    </form>
                  ) : null}
                </article>
              ))
            ) : (
              <p className="session-empty">No hay objeciones.</p>
            )}
            {readiness.editable ? (
              <AddForm label="Añadir objeción">
                <form action={addObjection} className="work-form">
                  {hidden}
                  <label>
                    Sobre qué
                    <select name="alternativeId" defaultValue="">
                      <option value="">La decisión completa</option>
                      {alternatives.map((alternative) => (
                        <option key={alternative.id} value={alternative.id}>
                          {alternative.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Objeción
                    <textarea name="statement" required />
                  </label>
                  <label>
                    Evidencia (una referencia por línea, opcional)
                    <textarea name="evidenceRefs" />
                  </label>
                  <button type="submit">Añadir objeción</button>
                </form>
              </AddForm>
            ) : null}
          </Section>
        </div>
      </div>

      {readiness.promotionReady && canPropose ? (
        <Section
          id="decision-send"
          title="Enviar a revisión"
          description="Crea una revisión con este documento. No aprueba ni publica nada."
        >
          <form action={promoteDecision} className="work-form is-wide">
            {hidden}
            <input
              type="hidden"
              name="capturedEventId"
              value={candidate.capturedEventId ?? ""}
            />
            <label>
              Resumen
              <input
                name="summary"
                required
                defaultValue={`Promote architecture decision: ${candidate.title}`}
              />
            </label>
            <label>
              Ruta del documento en la base de conocimiento
              <input name="path" required defaultValue={defaultPath} />
            </label>
            <label>
              Contenido propuesto
              <textarea
                name="content"
                required
                defaultValue={promotionContent(candidate, selected)}
                rows={18}
              />
            </label>
            <p className="work-hint">
              Debe cumplir el perfil de conocimiento activo de la base.
            </p>
            <label>
              Motivo
              <textarea
                name="reason"
                required
                defaultValue="Promote the captured, consulted decision through the governed human review boundary."
              />
            </label>
            <button type="submit" className="button-primary">
              Crear revisión
            </button>
          </form>
        </Section>
      ) : null}
      <Records>
        <Record
          title="Decisión"
          items={[
            ["Decisión", candidate.id],
            ["Versión de la decisión", String(candidate.version)],
            [
              "Identidad de quien decide",
              candidate.decisionAuthorityPrincipalId,
            ],
            ["Referencias afectadas", candidate.affectedRefs.join(", ")],
            ["Evidencia", candidate.evidenceRefs.join(", ")],
            ["Elementos de trabajo", snapshot.affectedObjectRefIds.join(", ")],
            ["Movimiento de evidencia", candidate.capturedEventId],
            ["Revisión", candidate.reviewId],
            ["Versión publicada", candidate.publishedRevision],
            ["Sustituye a", candidate.supersedesCandidateId],
            ["Sustituida por", candidate.supersededByCandidateId],
            ["Versión del conocimiento", state.session.contextRevisionSetHash],
          ]}
        />
        <Record
          title="Alternativas, consultas y objeciones"
          items={[
            ...alternatives.map((item): [string, string] => [
              `Alternativa: ${item.title}`,
              item.id,
            ]),
            ...consultations.map((item): [string, string] => [
              `Consulta: ${item.question}`,
              item.id,
            ]),
            ...objections.map((item): [string, string] => [
              `Objeción: ${item.statement}`,
              item.id,
            ]),
          ]}
        />
        <Record
          title="Personas"
          items={state.principals.map((principal) => [
            principalName(principal.id),
            principal.id,
          ])}
        />
      </Records>
    </main>
  );
}
