import Link from "next/link";
import {
  Empty,
  PageHeader,
  Row,
  Rows,
  Section,
  Status,
  TechDetails,
} from "../components/ui";
import { akp } from "../../lib/api";
import { codeLabel, dateTimeLabel } from "../../lib/labels";
import { principalNamer } from "../../lib/people";
import { providersLabel } from "../../lib/team-policies";
import {
  decisionState,
  objectClassLabel,
  reviewState,
  sessionState,
} from "../../lib/work-labels";
import { ActionResult } from "./action-result";
import { ContextNotice } from "./context-notice";
import { createDecision } from "./actions";

type Session = {
  id: string;
  spaceId: string;
  vaultId: string;
  purpose: string;
  workStatus: string;
  contextRevisionSetHash?: string | null;
};

type Principal = {
  id: string;
  kind: string;
  user_id: string | null;
  state: string;
  display_name?: string | null;
};

type ExternalRef = {
  id: string;
  provider: string;
  objectType: string;
  externalId: string;
  title: string | null;
  workObjectClass: string | null;
};

type SessionState = {
  session: Session;
  principals: Principal[];
  participants?: Array<{ user_id: string; role: string }>;
  contextRevision: {
    status: string;
    changedDimensions?: string[];
  };
};

type Decision = {
  id: string;
  title: string;
  status: string;
  decisionAuthorityPrincipalId: string;
  reviewId?: string | null;
  reviewStatus?: string | null;
  publishedRevision?: string | null;
  updatedAt: string;
};

export default async function DecisionsPage({
  searchParams,
}: {
  searchParams: Promise<{
    sessionId?: string;
    notice?: string;
    error?: string;
  }>;
}) {
  const query = await searchParams;
  const sessionsResponse = await akp<{ sessions: Session[] }>("/v1/sessions");
  const selected =
    sessionsResponse.sessions.find(
      (session) => session.id === query.sessionId,
    ) ?? sessionsResponse.sessions[0];

  if (!selected) {
    return (
      <main>
        <PageHeader
          title="Decisiones de arquitectura"
          description="Cada decisión pasa por consulta y revisión antes de publicarse."
        />
        <Empty
          action={
            <Link className="button" href="/getting-started">
              Ver primeros pasos
            </Link>
          }
        >
          Una decisión se toma dentro de una sesión de trabajo y no tienes
          ninguna visible. Pide a quien lleva el trabajo que te añada a la suya.
        </Empty>
      </main>
    );
  }

  const [state, decisionsResponse, refsResponse] = await Promise.all([
    akp<SessionState>(`/v1/sessions/${encodeURIComponent(selected.id)}/state`),
    akp<{ decisions: Decision[] }>(
      `/v1/sessions/${encodeURIComponent(selected.id)}/decisions`,
    ),
    akp<{ refs: ExternalRef[] }>(
      `/v1/sessions/${encodeURIComponent(selected.id)}/external-refs`,
    ),
  ]);
  const humanPrincipals = state.principals.filter(
    (principal) => principal.kind === "HUMAN" && principal.state === "ACTIVE",
  );
  const workObjects = refsResponse.refs.filter(
    (ref) => ref.workObjectClass !== null,
  );

  const principalName = principalNamer(state.principals);
  const roleOf = (principal: Principal) =>
    state.participants?.find((person) => person.user_id === principal.user_id)
      ?.role;
  const work = sessionState(selected.workStatus);
  const { decisions } = decisionsResponse;

  return (
    <main>
      <PageHeader
        title="Decisiones de arquitectura"
        description="Cada decisión pasa por consulta y revisión antes de publicarse."
        actions={
          humanPrincipals.length ? (
            <a className="button" href="#nueva-decision">
              Nueva decisión
            </a>
          ) : null
        }
      />
      <ActionResult notice={query.notice} error={query.error} />

      <Section
        id="decision-session"
        title="Sesión de trabajo"
        description="Las decisiones pertenecen a una sesión. Solo participan quienes están en ella."
      >
        <p className="decision-session">
          <Link href={`/sessions/${selected.id}`}>{selected.purpose}</Link>
          <Status tone={work.tone}>{work.label}</Status>
        </p>
        <ContextNotice status={state.contextRevision.status} />
        {sessionsResponse.sessions.length > 1 ? (
          <details>
            <summary>
              Cambiar de sesión ({sessionsResponse.sessions.length})
            </summary>
            <Rows>
              {sessionsResponse.sessions.map((session) => (
                <Row
                  key={session.id}
                  title={
                    <Link
                      href={`/decisions?sessionId=${session.id}`}
                      aria-current={
                        session.id === selected.id ? "true" : undefined
                      }
                    >
                      {session.purpose}
                    </Link>
                  }
                  meta={[
                    sessionState(session.workStatus).label,
                    session.id === selected.id ? "La que ves ahora" : null,
                  ]}
                />
              ))}
            </Rows>
          </details>
        ) : null}
        <TechDetails
          items={[
            ["Sesión", selected.id],
            ["Versión del conocimiento", selected.contextRevisionSetHash],
          ]}
        />
      </Section>

      <Section id="decision-list" title={`Decisiones (${decisions.length})`}>
        {decisions.length ? (
          <Rows>
            {decisions.map((decision) => {
              const about = decisionState(decision.status);
              const href = `/decisions/${decision.id}?sessionId=${selected.id}`;
              const review = decision.reviewStatus
                ? reviewState(decision.reviewStatus).label.toLowerCase()
                : null;
              return (
                <Row
                  key={decision.id}
                  title={<Link href={href}>{decision.title}</Link>}
                  status={<Status tone={about.tone}>{about.label}</Status>}
                  summary={about.meaning}
                  meta={[
                    `Decide ${principalName(decision.decisionAuthorityPrincipalId)}`,
                    decision.reviewId ? (
                      <Link href={`/reviews/${decision.reviewId}`}>
                        {review ? `Revisión ${review}` : "Ver su revisión"}
                      </Link>
                    ) : null,
                    `Actualizada el ${dateTimeLabel(decision.updatedAt)}`,
                  ]}
                  detail={
                    <TechDetails
                      items={[
                        ["Decisión", decision.id],
                        [
                          "Identidad de quien decide",
                          decision.decisionAuthorityPrincipalId,
                        ],
                        ["Versión publicada", decision.publishedRevision],
                      ]}
                    />
                  }
                  action={
                    <Link
                      className="button"
                      href={href}
                      aria-label={`Abrir: ${decision.title}`}
                    >
                      Abrir
                    </Link>
                  }
                />
              );
            })}
          </Rows>
        ) : (
          <Empty>
            Esta sesión todavía no tiene decisiones. Plantea la primera con el
            formulario de abajo.
          </Empty>
        )}
      </Section>

      <Section
        id="nueva-decision"
        title="Nueva decisión"
        description="Describe el problema. Después se añaden alternativas, se consulta y la persona responsable elige."
      >
        {humanPrincipals.length ? (
          <form action={createDecision} className="work-form">
            <input type="hidden" name="sessionId" value={selected.id} />
            <label>
              Quién decide
              <select
                name="decisionAuthorityPrincipalId"
                required
                aria-describedby="decider-hint"
              >
                {humanPrincipals.map((principal) => {
                  const role = roleOf(principal);
                  return (
                    <option key={principal.id} value={principal.id}>
                      {principalName(principal.id)}
                      {role ? `, ${codeLabel(role)} de la sesión` : ""}
                    </option>
                  );
                })}
              </select>
            </label>
            <div className="work-hint" id="decider-hint">
              <p>
                Solo una persona puede decidir. Lo que sugiera un agente no
                cuenta hasta que ella lo marque como considerado.
              </p>
              <TechDetails
                summary="Identificadores de estas personas"
                items={humanPrincipals.map((principal) => [
                  principalName(principal.id),
                  principal.user_id
                    ? `${principal.id} (usuario ${principal.user_id})`
                    : principal.id,
                ])}
              />
            </div>
            <label>
              Título
              <input name="title" required maxLength={200} />
            </label>
            <label>
              Problema
              <textarea name="problem" required />
            </label>
            <label>
              Contexto
              <textarea name="context" required />
            </label>
            <label>
              Motivos que la impulsan (uno por línea)
              <textarea name="drivers" required />
            </label>
            <label>
              Atributos de calidad (uno por línea)
              <textarea
                name="qualityAttributes"
                required
                aria-describedby="quality-hint"
              />
            </label>
            <p className="work-hint" id="quality-hint">
              Lo que la solución tiene que cuidar, por ejemplo seguridad,
              rendimiento o facilidad de cambio.
            </p>
            <label>
              Evidencia (una referencia por línea)
              <textarea name="evidenceRefs" required />
            </label>
            <label>
              Cómo se comprobará
              <textarea name="verificationPlan" required />
            </label>
            <fieldset>
              <legend>Elementos de trabajo afectados</legend>
              {workObjects.length ? (
                workObjects.map((ref) => (
                  <label key={ref.id}>
                    <input
                      type="checkbox"
                      name="affectedObjectRefIds"
                      value={ref.id}
                    />
                    {ref.title?.trim() || ref.externalId} (
                    {objectClassLabel(ref.workObjectClass).toLowerCase()} en{" "}
                    {providersLabel([ref.provider])})
                  </label>
                ))
              ) : (
                <p className="muted">
                  Esta sesión no tiene elementos de trabajo vinculados.
                </p>
              )}
            </fieldset>
            <details>
              <summary>Plazos y referencias opcionales</summary>
              <div className="work-form">
                <label>
                  Referencias afectadas (una por línea)
                  <textarea name="affectedRefs" />
                </label>
                <label>
                  Comprobar antes de
                  <input
                    name="verificationDueAt"
                    placeholder="2026-10-01T12:00:00Z"
                    aria-describedby="date-hint"
                  />
                </label>
                <label>
                  Fecha límite para decidir
                  <input
                    name="decisionDeadline"
                    placeholder="2026-10-01T12:00:00Z"
                    aria-describedby="date-hint"
                  />
                </label>
                <p className="work-hint" id="date-hint">
                  Escribe las fechas como 2026-10-01T12:00:00Z: año, mes, día y
                  hora UTC.
                </p>
                <label>
                  Identificador de la decisión a la que sustituye
                  <input name="supersedesCandidateId" />
                </label>
              </div>
            </details>
            <button type="submit" className="button-primary">
              Crear decisión
            </button>
          </form>
        ) : (
          <Empty>
            No hay personas activas en esta sesión que puedan decidir. Añade a
            una para plantear una decisión.
          </Empty>
        )}
      </Section>
    </main>
  );
}
