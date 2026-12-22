import Link from "next/link";
import { Notice, PageHeader, Status } from "../../components/ui";
import { akp, akpPage } from "../../../lib/api";
import { codeLabel, dateTimeLabel } from "../../../lib/labels";
import { principalNamer } from "../../../lib/people";
import { providersLabel } from "../../../lib/team-policies";
import {
  contextState,
  dimensionLabel,
  durationLabel,
  eventLabel,
  objectClassLabel,
  providerHealthLabel,
  quantity,
  sentenceList,
  sessionState,
  sourceAuthorityLabel,
} from "../../../lib/work-labels";
import { ActionResult } from "../../decisions/action-result";
import { ContextNotice } from "../../decisions/context-notice";
import { Record, Records } from "../../work/records";
import { linkProviderReference } from "./actions";
import { Handoff } from "./handoff";
import {
  eventPayload,
  openHandoffText,
  sessionObjectGroups,
  sessionPending,
  type HandoffView,
  type SessionEvent,
} from "./session-object";

type Session = {
  id: string;
  spaceId: string;
  vaultId: string;
  projectId: string | null;
  purpose: string;
  contextBudget: number;
  coordinationVersion: number;
  workStatus: string;
  outcome: string | null;
  followUps: string[];
  touchedResources: string[];
  contextRevisionSetHash: string | null;
  role: string;
};

type Participant = {
  user_id: string;
  role: string;
  joined_at: string;
  display_name: string;
};

type Principal = {
  id: string;
  kind: string;
  user_id: string | null;
  parent_principal_id: string | null;
  policy_revision: number;
  state: string;
  created_at: string;
  display_name: string;
};

type Claim = {
  id: string;
  sessionId: string;
  workKey: string;
  ownerId: string;
  ownerPrincipalId: string;
  status: string;
  fencingToken: number;
  leaseExpiresAt: string;
  version: number;
  createdAt: string;
  updatedAt: string;
};

type ExternalRef = {
  id: string;
  provider: string;
  objectType: string;
  externalId: string;
  title: string | null;
  authority: string;
  workObjectClass: string | null;
  sourceRevision: string | null;
  updatedAt: string;
};

type ProviderObject = {
  connectorId: string;
  provider: string;
  objectId: string;
  objectType: string;
  externalId: string;
  sourceRevision: string;
  title: string | null;
  canonicalUrl: string | null;
  providerHealth: string;
  providerLastErrorCode: string | null;
  lifecycle: string;
  observedAt: string;
  metadata: Record<string, unknown>;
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

type AuditEvent = {
  id: string | number;
  actor_id: string | null;
  principal_id: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  trace_id: string | null;
  created_at: string;
};

type ContextPacketSummary = {
  id: string;
  objectRefId: string | null;
  packetHash: string;
  corpusRevision: string;
  createdAt: string;
  expiresAt: string | null;
};

type SessionState = {
  session: Session;
  participants: Participant[];
  principals: Principal[];
  assignedPrincipals: string[];
  claims: Claim[];
  contextPackets: ContextPacketSummary[];
  events: SessionEvent[];
  snapshotVersion: number;
  eventWindow: {
    total: number;
    returned: number;
    truncated: boolean;
    oldestVersion: number | null;
    latestVersion: number | null;
  };
  contextRevision: {
    status: string;
    changedDimensions: string[];
    pinned: {
      revisionSetHash?: string;
    } | null;
    current: {
      revisionSetHash?: string;
    };
  };
  offlineStatus: {
    offline: true;
    capturedAt: string;
    stale: boolean;
    ageSeconds: number | null;
    status: string;
    unavailableLiveChannels: string[];
    queuedDraftCount: number;
    mustRevalidateOnReconnect: boolean;
  };
};

/** The rest of the activity opens on request. */
const ACTIVITY_AT_FIRST = 12;

/** A reservation holds only until its date; after it, it protects nothing. */
function heldNow(claim: Claim): boolean {
  return (
    claim.status === "ACTIVE" &&
    new Date(claim.leaseExpiresAt).valueOf() >= Date.now()
  );
}

function eventText(event: SessionEvent): string {
  const payload = eventPayload(event.payload);
  for (const value of [payload.title, payload.summary, payload.message])
    if (typeof value === "string" && value.trim()) return value;
  return "Registrado sin texto";
}

const byNewest = (left: Claim, right: Claim) =>
  Number(heldNow(right)) - Number(heldNow(left)) ||
  right.updatedAt.localeCompare(left.updatedAt);

export default async function SessionObjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ notice?: string; error?: string }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const [state, refsResponse, providerResponse, me] = await Promise.all([
    akpPage<SessionState>(`/v1/sessions/${encodeURIComponent(id)}/state`),
    akpPage<{ refs: ExternalRef[] }>(
      `/v1/sessions/${encodeURIComponent(id)}/external-refs`,
    ),
    akpPage<{ objects: ProviderObject[] }>(
      `/v1/sessions/${encodeURIComponent(id)}/provider-objects?limit=50`,
    ),
    akp<OperatorMe>("/v1/operator/me"),
  ]);
  const { session, contextRevision, offlineStatus, eventWindow } = state;
  const captures = sessionObjectGroups(state.events).captures;
  const pending = sessionPending(state.events, session.followUps);
  const personNames = new Map(
    state.participants.map((person) => [person.user_id, person.display_name]),
  );
  // Someone who left the session has no name here; the id still tells them apart.
  const principalName = principalNamer(state.principals);
  const known = new Set(state.principals.map((principal) => principal.id));
  const receiverName = (
    toPrincipalId: string | null,
    toUserId: string | null,
  ) =>
    !toPrincipalId && !toUserId
      ? "alguien que no consta"
      : toPrincipalId && known.has(toPrincipalId)
        ? principalName(toPrincipalId)
        : ((toUserId && personNames.get(toUserId)) ??
          "alguien que ya no está en la sesión");
  const workRefs = refsResponse.refs.filter(
    (ref) => ref.workObjectClass !== null,
  );
  const canPropose = Boolean(
    me.actor?.memberships.some(
      (membership) =>
        membership.spaceId === state.session.spaceId &&
        membership.permissions.includes("knowledge:propose"),
    ),
  );
  const canReadAudit = Boolean(
    me.actor?.memberships.some(
      (membership) =>
        membership.spaceId === state.session.spaceId &&
        membership.pathPrefix === null &&
        membership.permissions.includes("admin"),
    ),
  );
  const auditResponse = canReadAudit
    ? await akp<{ events: AuditEvent[] }>(
        `/v1/audit-events?resourceType=agent_session&resourceId=${encodeURIComponent(id)}&limit=100`,
      )
    : { events: [] as AuditEvent[] };

  const work = sessionState(session.workStatus);
  const context = contextState(contextRevision.status);
  const people = state.participants;
  const agents = state.principals.filter(
    (principal) => principal.kind !== "HUMAN",
  );
  const activeAgents = agents.filter((agent) => agent.state === "ACTIVE");
  const inactiveAgents = agents.filter((agent) => agent.state !== "ACTIVE");
  const claims = [...state.claims].sort(byNewest);
  const held = claims.filter(heldNow).length;
  const expired = claims.filter(
    (claim) => claim.status === "ACTIVE" && !heldNow(claim),
  ).length;
  const handoffText = openHandoffText(pending);
  const handoffLink = pending.openHandoff ? (
    <>
      {handoffText}{" "}
      <a href={`#traspaso-${pending.openHandoff.id}`}>Ver ese traspaso</a>
    </>
  ) : null;
  const [latest, ...earlier] = pending.handoffs;
  const history = [...state.events].reverse();
  const showHandoff = (handoff: HandoffView, isLatest: boolean) => (
    <Handoff
      key={handoff.id}
      handoff={handoff}
      from={principalName(handoff.fromPrincipalId)}
      to={receiverName(handoff.toPrincipalId, handoff.toUserId)}
      latest={isLatest}
    />
  );
  const whatHappened = (event: SessionEvent) => {
    const payload = eventPayload(event.payload);
    const workKey = typeof payload.workKey === "string" ? payload.workKey : "";
    const handoff = pending.handoffs.find(
      (item) => item.id === String(event.id),
    );
    if (handoff)
      return `Traspasó ${workKey || "trabajo"} a ${receiverName(handoff.toPrincipalId, handoff.toUserId)}`;
    if (
      ["FINDING", "ARTIFACT", "DECISION_CANDIDATE"].includes(event.event_type)
    )
      return `${eventLabel(event.event_type)} nº ${event.id}`;
    return workKey
      ? `${eventLabel(event.event_type)}: ${workKey}`
      : eventLabel(event.event_type);
  };
  const timeline = (events: SessionEvent[]) => (
    <ol className="activity">
      {events.map((event) => (
        <li key={String(event.id)}>
          <time dateTime={event.created_at}>
            {dateTimeLabel(event.created_at).replace(/ UTC$/u, "")}
          </time>
          <span className="activity-who">
            {principalName(event.actor_principal_id)}
          </span>
          <span>{whatHappened(event)}</span>
        </li>
      ))}
    </ol>
  );

  return (
    <main>
      <PageHeader
        title={session.purpose}
        state={
          <>
            <Status tone={work.tone}>{work.label}</Status>
            <span>{quantity(people.length, "persona", "personas")}</span>
            <span>
              {quantity(
                activeAgents.length,
                "agente activo",
                "agentes activos",
              )}
            </span>
            <span>Tu papel: {codeLabel(session.role)}</span>
          </>
        }
        actions={
          <Link className="button" href={`/decisions?sessionId=${session.id}`}>
            Decisiones de la sesión
          </Link>
        }
      />
      <ActionResult notice={query.notice} error={query.error} />
      <ContextNotice status={contextRevision.status} />
      {session.outcome ? (
        <Notice tone="ok" title="Resultado">
          <p>{session.outcome}</p>
        </Notice>
      ) : null}

      <div className="home session">
        <div>
          <section aria-labelledby="session-handoffs">
            <h2 className="quiet-title" id="session-handoffs">
              Traspasos
            </h2>
            {latest ? (
              <>
                {showHandoff(latest, true)}
                {earlier.length ? (
                  <details
                    className="tech"
                    open={
                      pending.openHandoff !== null &&
                      pending.openHandoff.id !== latest.id
                    }
                  >
                    <summary>Traspasos anteriores ({earlier.length})</summary>
                    {earlier.map((handoff) => showHandoff(handoff, false))}
                  </details>
                ) : null}
              </>
            ) : (
              <p className="session-empty">
                Nadie ha traspasado trabajo en esta sesión.
              </p>
            )}
          </section>

          <div className="session-scopes">
            <section aria-labelledby="session-questions">
              <h2 id="session-questions">
                Preguntas y bloqueos registrados aparte
              </h2>
              {pending.recorded.length ? (
                <>
                  <ul>
                    {pending.recorded.map((event) => (
                      <li key={String(event.id)}>
                        {eventText(event)}
                        <span>
                          {eventLabel(event.event_type)} de{" "}
                          {principalName(event.actor_principal_id)},{" "}
                          {dateTimeLabel(event.created_at)}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <p>AKP no registra si se respondieron o se resolvieron.</p>
                </>
              ) : (
                <p>
                  No se registró ninguna pregunta ni bloqueo aparte en la
                  sesión. {handoffLink}
                </p>
              )}
            </section>
            <section aria-labelledby="session-followups">
              <h2 id="session-followups">Pendientes de la sesión completa</h2>
              {pending.followUps.length ? (
                <>
                  <ul>
                    {pending.followUps.map((item, index) => (
                      <li key={index}>{item}</li>
                    ))}
                  </ul>
                  <p>
                    Se escriben al actualizar toda la sesión. AKP no registra
                    cuáles se han terminado.
                  </p>
                </>
              ) : (
                <p>
                  Nadie ha anotado pendientes para la sesión completa.{" "}
                  {handoffLink}
                </p>
              )}
            </section>
          </div>

          {captures.length ? (
            <section
              className="session-part"
              aria-labelledby="session-findings"
            >
              <h2 id="session-findings">Hallazgos y decisiones</h2>
              <ul className="findings">
                {[...captures].reverse().map((event) => {
                  const candidate = eventPayload(
                    event.payload,
                  ).decisionWorkflowCandidateId;
                  return (
                    <li key={String(event.id)}>
                      <strong>
                        {typeof candidate === "string" ? (
                          <Link
                            href={`/decisions/${candidate}?sessionId=${session.id}`}
                          >
                            {eventText(event)}
                          </Link>
                        ) : (
                          eventText(event)
                        )}
                      </strong>
                      <span>
                        {eventLabel(event.event_type)} nº {event.id} de{" "}
                        {principalName(event.actor_principal_id)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          {workRefs.length || providerResponse.objects.length ? (
            <section className="session-part" aria-labelledby="session-work">
              <h2 id="session-work">Elementos de trabajo</h2>
              {workRefs.length ? (
                <table className="stack-table">
                  <thead>
                    <tr>
                      <th>Elemento</th>
                      <th>Tipo</th>
                      <th>Herramienta</th>
                      <th>Autoridad</th>
                    </tr>
                  </thead>
                  <tbody>
                    {workRefs.map((ref) => (
                      <tr key={ref.id}>
                        <td data-label="Elemento">
                          <Link
                            href={
                              ref.workObjectClass === "SERVICE"
                                ? `/services/${ref.id}?sessionId=${session.id}`
                                : `/work/${ref.id}?sessionId=${session.id}`
                            }
                          >
                            {ref.title?.trim() || ref.externalId}
                          </Link>
                        </td>
                        <td data-label="Tipo">
                          {objectClassLabel(ref.workObjectClass)}
                        </td>
                        <td data-label="Herramienta">
                          {providersLabel([ref.provider])}
                        </td>
                        <td data-label="Autoridad">
                          {sourceAuthorityLabel(ref.authority)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="session-empty">
                  Todavía no hay ninguno vinculado.
                </p>
              )}
              {providerResponse.objects.length ? (
                <details className="tech" open={!workRefs.length}>
                  <summary>
                    Tickets disponibles para vincular (
                    {providerResponse.objects.length})
                  </summary>
                  <p>
                    Vienen de integraciones de solo lectura. Vincular uno lo
                    añade a esta sesión como referencia de seguimiento; no lo
                    aprueba como conocimiento.
                    {canPropose
                      ? ""
                      : " Para vincularlos necesitas permiso para proponer conocimiento."}
                  </p>
                  <ul className="findings">
                    {providerResponse.objects.map((item) => {
                      const name = item.title?.trim() || item.externalId;
                      return (
                        <li
                          className="has-action"
                          key={`${item.connectorId}:${item.objectId}`}
                        >
                          <strong>
                            {item.canonicalUrl ? (
                              <a
                                href={item.canonicalUrl}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {name}
                              </a>
                            ) : (
                              name
                            )}
                          </strong>
                          <span>
                            {providersLabel([item.provider])}, visto el{" "}
                            {dateTimeLabel(item.observedAt)}. Integración:{" "}
                            {providerHealthLabel(
                              item.providerHealth,
                            ).toLowerCase()}
                            .
                          </span>
                          {canPropose ? (
                            <form action={linkProviderReference}>
                              <input
                                type="hidden"
                                name="sessionId"
                                value={session.id}
                              />
                              <input
                                type="hidden"
                                name="connectorId"
                                value={item.connectorId}
                              />
                              <input
                                type="hidden"
                                name="objectId"
                                value={item.objectId}
                              />
                              <input
                                type="hidden"
                                name="workObjectClass"
                                value="WORK_ITEM"
                              />
                              <button
                                type="submit"
                                aria-label={`Vincular a la sesión: ${name}`}
                              >
                                Vincular a la sesión
                              </button>
                            </form>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </details>
              ) : null}
            </section>
          ) : null}

          <section className="session-part" aria-labelledby="session-activity">
            <h2 id="session-activity">Actividad</h2>
            {eventWindow.truncated ? (
              <p className="session-empty">
                Se muestran los {eventWindow.returned} movimientos más recientes
                de {eventWindow.total}. Los traspasos, preguntas y hallazgos
                anteriores a esos no aparecen en esta página.
              </p>
            ) : null}
            {history.length ? (
              <>
                {timeline(history.slice(0, ACTIVITY_AT_FIRST))}
                {history.length > ACTIVITY_AT_FIRST ? (
                  <details className="tech">
                    <summary>
                      Actividad anterior ({history.length - ACTIVITY_AT_FIRST})
                    </summary>
                    {timeline(history.slice(ACTIVITY_AT_FIRST))}
                  </details>
                ) : null}
                <p className="session-empty">Horas en UTC.</p>
              </>
            ) : (
              <p className="session-empty">No hay movimientos registrados.</p>
            )}
          </section>
        </div>

        <aside className="home-side" aria-label="Quién participa">
          <section aria-labelledby="session-now">
            <h2 id="session-now">Quién tiene qué ahora</h2>
            {claims.length ? (
              <>
                {held === 0 && expired > 0 ? (
                  <p className="side-note">
                    Nadie tiene una reserva vigente: las que hay vencieron y ya
                    no impiden que otra persona o agente tome el trabajo.
                  </p>
                ) : null}
                <ul className="side-list">
                  {claims.map((claim) => {
                    const current = heldNow(claim);
                    const over = claim.status === "ACTIVE" && !current;
                    const owner = principalName(claim.ownerPrincipalId);
                    return (
                      <li key={claim.id}>
                        <strong>{claim.workKey}</strong>
                        <Status
                          tone={current ? "ok" : over ? "attention" : "quiet"}
                        >
                          {current
                            ? "Reserva vigente"
                            : over
                              ? "Reserva vencida"
                              : codeLabel(claim.status)}
                        </Status>
                        <span>
                          {current
                            ? `Lo tiene ${owner} hasta el ${dateTimeLabel(claim.leaseExpiresAt)}.`
                            : over
                              ? `Lo tenía ${owner} hasta el ${dateTimeLabel(claim.leaseExpiresAt)}.`
                              : `Lo tuvo ${owner}.`}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </>
            ) : (
              <p className="side-note">Nadie ha reservado trabajo.</p>
            )}
          </section>

          <section aria-labelledby="session-people">
            <h2 id="session-people">Personas</h2>
            {people.length ? (
              <ul className="side-people">
                {people.map((person) => (
                  <li key={person.user_id}>
                    <strong>{person.display_name}</strong>
                    <span>{codeLabel(person.role)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="side-note">No hay personas en esta sesión.</p>
            )}
          </section>

          <section aria-labelledby="session-agents">
            <h2 id="session-agents">Agentes activos</h2>
            {activeAgents.length ? (
              <ul className="side-people">
                {activeAgents.map((agent) => (
                  <li key={agent.id}>
                    <strong>{agent.display_name}</strong>
                    <span>
                      {agent.parent_principal_id
                        ? `en nombre de ${principalName(agent.parent_principal_id)}`
                        : codeLabel(agent.kind).toLowerCase()}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="side-note">Ninguno.</p>
            )}
            {inactiveAgents.length ? (
              <p className="side-note">
                {quantity(
                  inactiveAgents.length,
                  "agente más ya no actúa",
                  "agentes más ya no actúan",
                )}
                . Sus nombres están en el registro.
              </p>
            ) : null}
          </section>
        </aside>
      </div>

      <Records>
        <Record title="Conocimiento y copia">
          <dl>
            <div>
              <dt>Conocimiento usado</dt>
              <dd>
                <Status tone={context.tone}>{context.label}</Status>
                {contextRevision.changedDimensions.length ? (
                  <>
                    <br />
                    Cambió:{" "}
                    {sentenceList(
                      contextRevision.changedDimensions.map(dimensionLabel),
                    )}
                    .
                  </>
                ) : null}
              </dd>
            </div>
            <div>
              <dt>Copia para trabajar sin conexión</dt>
              <dd>
                <Status tone={offlineStatus.stale ? "attention" : "ok"}>
                  {offlineStatus.stale ? "Desactualizada" : "Al día"}
                </Status>
                <br />
                Antigüedad:{" "}
                {offlineStatus.ageSeconds === null
                  ? "desconocida"
                  : durationLabel(offlineStatus.ageSeconds)}
                .{" "}
                {offlineStatus.queuedDraftCount
                  ? `${quantity(offlineStatus.queuedDraftCount, "borrador espera", "borradores esperan")} para enviarse.`
                  : "Ningún borrador espera para enviarse."}{" "}
                {offlineStatus.mustRevalidateOnReconnect
                  ? "Al reconectar hay que volver a validarla."
                  : "Al reconectar no hace falta volver a validarla."}
              </dd>
            </div>
            <div>
              <dt>Contexto usado por el agente</dt>
              <dd>
                {state.contextPackets.length
                  ? `Consultó ${quantity(state.contextPackets.length, "paquete de contexto", "paquetes de contexto")}.`
                  : "Todavía no consta ninguno."}
              </dd>
            </div>
            <div>
              <dt>Recursos que tocó la sesión</dt>
              <dd>
                {session.touchedResources.length ? (
                  <code>{session.touchedResources.join(", ")}</code>
                ) : (
                  "Nadie los anotó al actualizar la sesión."
                )}
              </dd>
            </div>
          </dl>
        </Record>
        <Record
          title="Versiones"
          items={[
            ["Sesión", session.id],
            [
              "Versión fijada al empezar",
              session.contextRevisionSetHash ??
                contextRevision.pinned?.revisionSetHash,
            ],
            ["Versión actual", contextRevision.current.revisionSetHash],
            [
              "Partes que cambiaron",
              contextRevision.changedDimensions.join(", "),
            ],
            [
              "Versión de coordinación e instantánea",
              `${session.coordinationVersion}, ${state.snapshotVersion}`,
            ],
            [
              "Solo con conexión",
              offlineStatus.unavailableLiveChannels.join(", "),
            ],
            [
              "Copia",
              `${offlineStatus.status}, calculada el ${dateTimeLabel(offlineStatus.capturedAt)}`,
            ],
            [
              "Movimientos",
              `${eventWindow.returned} de ${eventWindow.total}, versiones ${eventWindow.oldestVersion ?? "sin número"} a ${eventWindow.latestVersion ?? "sin número"}`,
            ],
          ]}
        />
        <Record
          title="Personas"
          items={people.flatMap((person): Array<[string, string]> => {
            const identity = state.principals.find(
              (principal) =>
                principal.kind === "HUMAN" &&
                principal.user_id === person.user_id,
            );
            return [
              [
                `${person.display_name}, desde el ${dateTimeLabel(person.joined_at)}`,
                person.user_id,
              ],
              ...(identity
                ? [
                    [
                      `${person.display_name}, identidad ${codeLabel(identity.state).toLowerCase()}`,
                      identity.id,
                    ] as [string, string],
                  ]
                : []),
            ];
          })}
        />
        <Record
          title="Agentes"
          items={agents.map((agent) => [
            `${agent.display_name}, ${codeLabel(agent.state).toLowerCase()}${
              agent.parent_principal_id
                ? `, en nombre de ${principalName(agent.parent_principal_id)}`
                : ""
            }`,
            agent.id,
          ])}
        />
        <Record
          title="Reservas"
          items={claims.map((claim) => [
            `${claim.workKey}, turno ${claim.fencingToken}, hasta ${claim.leaseExpiresAt}`,
            claim.ownerPrincipalId,
          ])}
        />
        <Record
          title="Elementos vinculados"
          items={workRefs.map((ref) => [
            `${ref.title?.trim() || ref.externalId} (${ref.objectType})`,
            `${ref.externalId}${ref.sourceRevision ? `, versión ${ref.sourceRevision}` : ""}`,
          ])}
        >
          {workRefs.length ? null : (
            <p className="side-note">
              No hay tickets, servicios ni cambios de código vinculados
              {providerResponse.objects.length
                ? "."
                : ", ni tickets disponibles para vincular en esta base."}
            </p>
          )}
        </Record>
        <Record
          title="Tickets disponibles"
          items={providerResponse.objects.map((item) => [
            `${item.title?.trim() || item.externalId} (${item.objectType}, ${item.lifecycle})`,
            `${item.externalId}, versión ${item.sourceRevision}${item.providerLastErrorCode ? `, último error ${item.providerLastErrorCode}` : ""}`,
          ])}
        />
        {state.contextPackets.length ? (
          <Record title="Paquetes de contexto">
            <table className="stack-table">
              <thead>
                <tr>
                  <th>Paquete</th>
                  <th>Huella</th>
                  <th>Versión del contenido</th>
                  <th>Sobre</th>
                  <th>Fecha</th>
                </tr>
              </thead>
              <tbody>
                {state.contextPackets.map((packet) => (
                  <tr key={packet.id}>
                    <td data-label="Paquete">
                      <code>{packet.id}</code>
                    </td>
                    <td data-label="Huella">
                      <code>{packet.packetHash}</code>
                    </td>
                    <td data-label="Versión del contenido">
                      <code>{packet.corpusRevision}</code>
                    </td>
                    <td data-label="Sobre">
                      {packet.objectRefId ? (
                        <Link
                          href={`/work/${packet.objectRefId}?sessionId=${session.id}`}
                        >
                          Elemento de trabajo
                        </Link>
                      ) : (
                        "Toda la sesión"
                      )}
                    </td>
                    <td data-label="Fecha">
                      {dateTimeLabel(packet.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Record>
        ) : null}
        <Record title="Auditoría">
          {!canReadAudit ? (
            <p>
              Para ver la auditoría necesitas permiso de administración sobre
              todo este espacio.
            </p>
          ) : auditResponse.events.length ? (
            <table className="stack-table">
              <thead>
                <tr>
                  <th>Acción</th>
                  <th>Identidad</th>
                  <th>Usuario</th>
                  <th>Fecha</th>
                  <th>Traza</th>
                </tr>
              </thead>
              <tbody>
                {auditResponse.events.map((event) => (
                  <tr key={String(event.id)}>
                    <td data-label="Acción">
                      <code>{event.action}</code>
                    </td>
                    <td data-label="Identidad">
                      {principalName(event.principal_id)}
                    </td>
                    <td data-label="Usuario">
                      {(event.actor_id && personNames.get(event.actor_id)) ||
                        (event.actor_id ? (
                          <code>{event.actor_id}</code>
                        ) : (
                          "Sin indicar"
                        ))}
                    </td>
                    <td data-label="Fecha">
                      {dateTimeLabel(event.created_at)}
                    </td>
                    <td data-label="Traza">
                      <code>{event.trace_id ?? "Sin traza"}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p>No hay acciones de auditoría para esta sesión.</p>
          )}
        </Record>
      </Records>
    </main>
  );
}
