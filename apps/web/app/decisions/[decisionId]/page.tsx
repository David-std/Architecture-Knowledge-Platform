import Link from "next/link";
import { akp } from "../../../lib/api";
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

function short(value: string | null | undefined): string {
  return value ? value.slice(0, 12) : "—";
}

function list(values: string[]): string {
  return values.length ? values.join(" · ") : "—";
}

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
        <p className="muted">Decisión de arquitectura</p>
        <h1>Abre la decisión desde su sesión</h1>
        <div className="card">
          Cada decisión pertenece a una sesión de trabajo. Ábrela desde{" "}
          <Link href="/decisions">Decisiones</Link> para ver solo lo que esa
          sesión te permite.
        </div>
      </main>
    );
  }

  const sessionId = query.sessionId;
  const [snapshot, state, me] = await Promise.all([
    akp<DecisionSnapshot>(
      `/v1/sessions/${encodeURIComponent(sessionId)}/decisions/${encodeURIComponent(decisionId)}`,
    ),
    akp<SessionState>(`/v1/sessions/${encodeURIComponent(sessionId)}/state`),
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

  return (
    <main>
      <p className="muted">Decisión de arquitectura</p>
      <h1>{candidate.title}</h1>
      <p>
        <Link href={`/decisions?sessionId=${sessionId}`}>
          ← Todas las decisiones de {state.session.purpose}
        </Link>
      </p>

      {query.notice ? <p className="card">{query.notice}</p> : null}
      {query.error ? (
        <p className="card">
          <strong>No se pudo completar la acción:</strong> {query.error}
        </p>
      ) : null}

      <div className="grid">
        <section className="card">
          <p className="muted">Estado de la decisión</p>
          <p className="metric">{candidate.status}</p>
          <p>versión {candidate.version}</p>
          <p>
            decide <code>{short(candidate.decisionAuthorityPrincipalId)}</code>
            {isAuthority ? " · decides tú" : ""}
          </p>
          <p>
            versión del conocimiento{" "}
            <code>{short(state.session.contextRevisionSetHash)}</code> ·{" "}
            {state.contextRevision.status}
          </p>
          {candidate.reviewId ? (
            <p>
              <Link href={`/reviews/${candidate.reviewId}`}>
                Revisión {short(candidate.reviewId)} ·{" "}
                {candidate.reviewStatus ?? "vinculada"}
              </Link>
            </p>
          ) : null}
          {candidate.publishedRevision ? (
            <p>
              publicada <code>{short(candidate.publishedRevision)}</code>
            </p>
          ) : null}
        </section>

        <section className="card">
          <p className="muted">¿Se puede elegir ya?</p>
          <p className="metric">
            {readiness.selectionReady ? "Lista para elegir" : "Aún no"}
          </p>
          <p>
            alternativas consideradas: {readiness.consideredAlternatives} / 2
          </p>
          <p>consultas respondidas: {readiness.respondedConsultations} / 1</p>
          <p>objeciones abiertas: {readiness.openObjections}</p>
          <p className="muted">
            Las sugerencias de los agentes solo cuentan cuando la persona que
            decide las marca como consideradas.
          </p>
        </section>
      </div>

      <h2>Planteamiento</h2>
      <div className="grid">
        <section className="card">
          <h3>Problema</h3>
          <p>{candidate.problem}</p>
          <h3>Contexto</h3>
          <p>{candidate.context}</p>
        </section>
        <section className="card">
          <h3>Motivos que la impulsan</h3>
          <p>{list(candidate.drivers)}</p>
          <h3>Atributos de calidad</h3>
          <p>{list(candidate.qualityAttributes)}</p>
          <h3>Referencias afectadas</h3>
          <p>{list(candidate.affectedRefs)}</p>
          <h3>Elementos de trabajo afectados</h3>
          {snapshot.affectedObjectRefIds.length ? (
            <ul>
              {snapshot.affectedObjectRefIds.map((objectRefId) => (
                <li key={objectRefId}>
                  <Link href={`/work/${objectRefId}?sessionId=${sessionId}`}>
                    elemento de trabajo {short(objectRefId)}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p>—</p>
          )}
          <h3>Evidencia</h3>
          <p>{list(candidate.evidenceRefs)}</p>
        </section>
        <section className="card">
          <h3>Cómo se comprobará</h3>
          <p>{candidate.verificationPlan}</p>
          <p>
            comprobar antes de {candidate.verificationDueAt ?? "sin fecha"} ·
            decidir antes de {candidate.decisionDeadline ?? "sin fecha"}
          </p>
          {candidate.supersedesCandidateId ? (
            <p>
              sustituye a <code>{short(candidate.supersedesCandidateId)}</code>
            </p>
          ) : null}
          {candidate.supersededByCandidateId ? (
            <p>
              sustituida por{" "}
              <code>{short(candidate.supersededByCandidateId)}</code>
            </p>
          ) : null}
        </section>
      </div>

      <h2>Alternativas</h2>
      <div className="grid">
        {alternatives.map((alternative) => (
          <section className="card" key={alternative.id}>
            <p>
              <span className="badge">{alternative.origin}</span>
              <span className="badge">{alternative.status}</span>
            </p>
            <h3>{alternative.title}</h3>
            <p>{alternative.description}</p>
            <p>
              <strong>Ventajas e inconvenientes:</strong>{" "}
              {alternative.tradeoffs}
            </p>
            <p className="muted">evidencia {list(alternative.evidenceRefs)}</p>
            {alternative.decidedByPrincipalId ? (
              <p className="muted">
                valorada por {short(alternative.decidedByPrincipalId)}
              </p>
            ) : null}
            {isAuthority &&
            readiness.editable &&
            alternative.status !== "REJECTED" ? (
              <form action={decideAlternative} className="inline-actions">
                <input type="hidden" name="sessionId" value={sessionId} />
                <input type="hidden" name="decisionId" value={candidate.id} />
                <input
                  type="hidden"
                  name="alternativeId"
                  value={alternative.id}
                />
                <button type="submit" name="decision" value="CONSIDER">
                  Considerar
                </button>
                <button type="submit" name="decision" value="REJECT">
                  Descartar
                </button>
              </form>
            ) : null}
          </section>
        ))}
      </div>

      {readiness.editable ? (
        <section className="card" style={{ marginTop: 18 }}>
          <h3>Añadir alternativa</h3>
          <form action={addAlternative} className="stack">
            <input type="hidden" name="sessionId" value={sessionId} />
            <input type="hidden" name="decisionId" value={candidate.id} />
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
              Evidence refs · one per line
              <textarea name="evidenceRefs" />
            </label>
            <button type="submit">Añadir alternativa</button>
          </form>
        </section>
      ) : null}

      <h2>Consultas y objeciones</h2>
      <div className="grid">
        <section className="card">
          <h3>Consultas</h3>
          {consultations.length ? (
            consultations.map((consultation) => (
              <article key={consultation.id} style={{ marginBottom: 18 }}>
                <p>
                  <span className="badge">{consultation.status}</span>
                  {consultation.position ? (
                    <span className="badge">{consultation.position}</span>
                  ) : null}
                </p>
                <p>{consultation.question}</p>
                <p className="muted">
                  consultada a {short(consultation.reviewerPrincipalId)}
                </p>
                {consultation.response ? <p>{consultation.response}</p> : null}
                {consultation.status === "REQUESTED" &&
                consultation.reviewerPrincipalId === currentPrincipal?.id ? (
                  <form action={respondConsultation} className="stack">
                    <input type="hidden" name="sessionId" value={sessionId} />
                    <input
                      type="hidden"
                      name="decisionId"
                      value={candidate.id}
                    />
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
            <p className="muted">No se ha pedido ninguna consulta.</p>
          )}

          {readiness.editable && consultantOptions.length ? (
            <form action={requestConsultation} className="stack">
              <input type="hidden" name="sessionId" value={sessionId} />
              <input type="hidden" name="decisionId" value={candidate.id} />
              <label>
                Persona a consultar (independiente)
                <select name="reviewerPrincipalId" required>
                  {consultantOptions.map((principal) => (
                    <option key={principal.id} value={principal.id}>
                      {short(principal.id)} · usuario {short(principal.user_id)}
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
          ) : null}
        </section>

        <section className="card">
          <h3>Objeciones</h3>
          {objections.length ? (
            objections.map((objection) => (
              <article key={objection.id} style={{ marginBottom: 18 }}>
                <p>
                  <span className="badge">{objection.status}</span>
                  {objection.alternativeId
                    ? ` sobre la alternativa ${short(objection.alternativeId)}`
                    : " sobre la decisión completa"}
                </p>
                <p>{objection.statement}</p>
                <p className="muted">
                  evidencia {list(objection.evidenceRefs)}
                </p>
                {objection.resolution ? (
                  <p>
                    <strong>Resolución:</strong> {objection.resolution}
                  </p>
                ) : null}
                {isAuthority &&
                readiness.editable &&
                objection.status === "OPEN" ? (
                  <form action={resolveObjection} className="stack">
                    <input type="hidden" name="sessionId" value={sessionId} />
                    <input
                      type="hidden"
                      name="decisionId"
                      value={candidate.id}
                    />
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
            <p className="muted">No hay objeciones.</p>
          )}

          {readiness.editable ? (
            <form action={addObjection} className="stack">
              <input type="hidden" name="sessionId" value={sessionId} />
              <input type="hidden" name="decisionId" value={candidate.id} />
              <label>
                Sobre qué · alternativa opcional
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
                Evidence refs · one per line
                <textarea name="evidenceRefs" />
              </label>
              <button type="submit">Añadir objeción</button>
            </form>
          ) : null}
        </section>
      </div>

      <h2>Elegir, guardar y enviar a revisión</h2>
      <div className="grid">
        <section className="card">
          <h3>Elegir alternativa</h3>
          {isAuthority && readiness.selectionReady ? (
            <form action={selectAlternative} className="stack">
              <input type="hidden" name="sessionId" value={sessionId} />
              <input type="hidden" name="decisionId" value={candidate.id} />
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
                Acciones de seguimiento · una por línea
                <textarea name="followUpActions" />
              </label>
              <label>
                Vigente desde · ISO 8601, opcional
                <input
                  name="effectiveFrom"
                  placeholder="2026-10-01T00:00:00Z"
                />
              </label>
              <label>
                Vigente hasta · ISO 8601, opcional
                <input
                  name="effectiveUntil"
                  placeholder="2027-10-01T00:00:00Z"
                />
              </label>
              <button type="submit">Elegir y preparar revisión</button>
            </form>
          ) : (
            <p className="muted">
              Para elegir hace falta que decida la persona responsable, con al
              menos dos alternativas consideradas, una consulta independiente
              respondida y ninguna objeción abierta.
            </p>
          )}

          {candidate.selectedAlternativeId ? (
            <>
              <p>
                elegida{" "}
                <strong>
                  {selected?.title ?? short(candidate.selectedAlternativeId)}
                </strong>
              </p>
              <p>{candidate.consequences}</p>
              <p className="muted">
                vigente desde {candidate.effectiveFrom ?? "sin límite"} hasta{" "}
                {candidate.effectiveUntil ?? "sin límite"}
              </p>
              <p>seguimiento {list(candidate.followUpActions)}</p>
            </>
          ) : null}
        </section>

        <section className="card">
          <h3>Guardar como evidencia</h3>
          <p className="muted">
            Guarda la decisión tal como está como evidencia de la sesión. No la
            publica como conocimiento aprobado.
          </p>
          {readiness.captureReady && !candidate.capturedEventId ? (
            <form action={captureDecision}>
              <input type="hidden" name="sessionId" value={sessionId} />
              <input type="hidden" name="decisionId" value={candidate.id} />
              <button type="submit">Guardar como evidencia</button>
            </form>
          ) : null}
          {candidate.capturedEventId ? (
            <p>
              evento <code>{candidate.capturedEventId}</code>
            </p>
          ) : (
            <p className="muted">Todavía no se ha guardado como evidencia.</p>
          )}
        </section>

        <section className="card">
          <h3>Enviar a revisión</h3>
          {readiness.promotionReady && canPropose ? (
            <form action={promoteDecision} className="stack">
              <input type="hidden" name="sessionId" value={sessionId} />
              <input type="hidden" name="decisionId" value={candidate.id} />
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
              <label>
                Motivo
                <textarea
                  name="reason"
                  required
                  defaultValue="Promote the captured, consulted decision through the governed human review boundary."
                />
              </label>
              <p className="muted">
                El contenido debe cumplir el perfil de conocimiento activo.
                Enviar crea una revisión; no aprueba la publicación.
              </p>
              <button type="submit">Crear revisión</button>
            </form>
          ) : candidate.reviewId ? (
            <p>
              Ya está en{" "}
              <Link href={`/reviews/${candidate.reviewId}`}>
                la revisión {short(candidate.reviewId)}
              </Link>
              .
            </p>
          ) : (
            <p className="muted">
              Para enviarla hay que guardarla antes como evidencia y tener
              permiso para proponer conocimiento en todo el vault.
            </p>
          )}
        </section>
      </div>
    </main>
  );
}
