import Link from "next/link";
import { Empty, PageHeader, Status } from "../components/ui";
import { akp } from "../../lib/api";
import { codeLabel, relativeTime } from "../../lib/labels";
import { principalNamer } from "../../lib/people";
import { providersLabel } from "../../lib/team-policies";
import {
  decisionState,
  objectClassLabel,
  sessionState,
} from "../../lib/work-labels";
import { ActionResult } from "./action-result";
import { ContextNotice } from "./context-notice";
import { createDecision } from "./actions";
import { Record, Records } from "../work/records";
import { DecisionPreview } from "./decision-preview";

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

/** States in which someone still has to do something. */
const OPEN_STATES = [
  "DRAFT",
  "CONSULTATION",
  "READY_FOR_REVIEW",
  "PENDING_REVIEW",
];

export default async function DecisionsPage({
  searchParams,
}: {
  searchParams: Promise<{
    sessionId?: string;
    ver?: string;
    nueva?: string;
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
  const open = decisions.filter((decision) =>
    OPEN_STATES.includes(decision.status),
  );
  const groups = [
    { id: "decisions-open", title: "En curso", items: open },
    {
      id: "decisions-closed",
      title: "Cerradas",
      items: decisions.filter((decision) => !open.includes(decision)),
    },
  ].filter((group) => group.items.length);
  // A failed creation comes back here, so its form is what the person needs.
  const creating =
    !decisions.length || query.nueva === "1" || Boolean(query.error);
  const reading = creating
    ? undefined
    : (decisions.find((decision) => decision.id === query.ver) ??
      groups[0]?.items[0]);
  const listHref = `/decisions?sessionId=${selected.id}`;
  const detailHref = (decision: Decision) =>
    `/decisions/${decision.id}?sessionId=${selected.id}`;

  return (
    <main>
      <PageHeader
        title="Decisiones de arquitectura"
        description="Cada decisión pasa por consulta y revisión antes de publicarse."
        actions={
          humanPrincipals.length && !creating ? (
            <Link className="button" href={`${listHref}&nueva=1`}>
              Nueva decisión
            </Link>
          ) : null
        }
      />
      <ActionResult notice={query.notice} error={query.error} />
      <ContextNotice status={state.contextRevision.status} />

      <div className="split">
        <div className="split-list">
          <section aria-labelledby="decision-session">
            <h2 id="decision-session">Sesión de trabajo</h2>
            <div className="decision-session">
              <Link href={`/sessions/${selected.id}`}>{selected.purpose}</Link>
              <Status tone={work.tone}>{work.label}</Status>
              {sessionsResponse.sessions.length > 1 ? (
                <details>
                  <summary>
                    Cambiar de sesión ({sessionsResponse.sessions.length})
                  </summary>
                  <ul>
                    {sessionsResponse.sessions.map((session) => (
                      <li key={session.id}>
                        <Link
                          className="pick"
                          href={`/decisions?sessionId=${session.id}`}
                          aria-current={
                            session.id === selected.id ? "true" : undefined
                          }
                        >
                          {session.purpose}
                          <span className="pick-meta">
                            {sessionState(session.workStatus).label}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </div>
          </section>
          {groups.map((group) => (
            <section key={group.id} aria-labelledby={group.id}>
              <h2 id={group.id}>
                {group.title} <span>{group.items.length}</span>
              </h2>
              <ul>
                {group.items.map((decision) => {
                  const about = decisionState(decision.status);
                  const content = (
                    <>
                      <strong>{decision.title}</strong>
                      <span className="pick-meta">
                        <Status tone={about.tone}>{about.label}</Status>
                        <time dateTime={decision.updatedAt}>
                          {relativeTime(decision.updatedAt)}
                        </time>
                      </span>
                    </>
                  );
                  return (
                    <li key={decision.id}>
                      <Link
                        className="pick pick-wide"
                        href={`${listHref}&ver=${decision.id}`}
                        aria-current={
                          decision.id === reading?.id ? "true" : undefined
                        }
                        scroll={false}
                      >
                        {content}
                      </Link>
                      <Link
                        className="pick pick-narrow"
                        href={detailHref(decision)}
                      >
                        {content}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {decisions.length ? null : (
            <section aria-labelledby="decisions-none">
              <h2 id="decisions-none">
                Decisiones <span>0</span>
              </h2>
              <p className="decision-none">
                Esta sesión todavía no tiene ninguna. Plantea la primera con el
                formulario.
              </p>
            </section>
          )}
        </div>

        {reading ? (
          <DecisionPreview
            sessionId={selected.id}
            decision={reading}
            principalName={principalName}
            href={detailHref(reading)}
          />
        ) : creating ? (
          <section
            className="split-view is-form"
            id="nueva-decision"
            aria-labelledby="new-decision"
          >
            <div className="split-view-head">
              <div>
                <h2 id="new-decision">Nueva decisión</h2>
                <p>
                  Describe el problema. Después se añaden alternativas, se
                  consulta y la persona responsable elige.
                </p>
              </div>
              {decisions.length ? (
                <Link className="button" href={listHref}>
                  Cancelar
                </Link>
              ) : null}
            </div>
            {humanPrincipals.length ? (
              <form action={createDecision} className="work-form is-split">
                <input type="hidden" name="sessionId" value={selected.id} />
                <label className="is-wide">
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
                <div className="work-hint is-wide" id="decider-hint">
                  <p>
                    Solo una persona puede decidir. Lo que sugiera un agente no
                    cuenta hasta que ella lo marque como considerado.
                  </p>
                </div>
                <label className="is-wide">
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
                <p className="work-hint is-second" id="quality-hint">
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
                <fieldset className="is-wide">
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
                <details className="is-wide">
                  <summary>Plazos y referencias opcionales</summary>
                  <div className="work-form is-split">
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
                    <p className="work-hint is-wide" id="date-hint">
                      Escribe las fechas como 2026-10-01T12:00:00Z: año, mes,
                      día y hora UTC.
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
                No hay personas activas en esta sesión que puedan decidir. Añade
                a una para plantear una decisión.
              </Empty>
            )}
          </section>
        ) : null}
      </div>

      <Records>
        <Record
          title="Sesión"
          items={[
            ["Sesión", selected.id],
            ["Versión del conocimiento", selected.contextRevisionSetHash],
          ]}
        />
        <Record
          title="Personas que pueden decidir"
          items={humanPrincipals.map((principal) => [
            principalName(principal.id),
            principal.user_id
              ? `${principal.id} (usuario ${principal.user_id})`
              : principal.id,
          ])}
        />
        <Record
          title="Decisiones"
          items={decisions.flatMap((decision): Array<[string, string]> => [
            [decision.title, decision.id],
            [
              `${decision.title}, identidad de quien decide`,
              decision.decisionAuthorityPrincipalId,
            ],
            ...(decision.publishedRevision
              ? [
                  [
                    `${decision.title}, versión publicada`,
                    decision.publishedRevision,
                  ] as [string, string],
                ]
              : []),
          ])}
        />
      </Records>
    </main>
  );
}
