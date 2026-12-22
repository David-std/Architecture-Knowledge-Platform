import Link from "next/link";
import {
  Empty,
  Notice,
  PageHeader,
  Row,
  Rows,
  Section,
  Status,
  TechDetails,
} from "../../components/ui";
import { akp } from "../../../lib/api";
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
import { linkProviderReference } from "./actions";
import { Handoff } from "./handoff";
import {
  eventPayload,
  openHandoffText,
  sessionObjectGroups,
  sessionPending,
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
    akp<SessionState>(`/v1/sessions/${encodeURIComponent(id)}/state`),
    akp<{ refs: ExternalRef[] }>(
      `/v1/sessions/${encodeURIComponent(id)}/external-refs`,
    ),
    akp<{ objects: ProviderObject[] }>(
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
  const history = [...state.events].reverse();
  const agentRow = (agent: Principal) => (
    <Row
      key={agent.id}
      title={agent.display_name}
      status={
        <Status tone={agent.state === "ACTIVE" ? "ok" : "quiet"}>
          {codeLabel(agent.state)}
        </Status>
      }
      meta={[
        codeLabel(agent.kind),
        agent.parent_principal_id
          ? `Actúa en nombre de ${principalName(agent.parent_principal_id)}`
          : null,
      ]}
    />
  );

  return (
    <main>
      <PageHeader
        title={session.purpose}
        description="Sesión de trabajo: quién tiene qué, qué se entregó y qué quedó abierto."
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

      <div className="columns">
        <div>
          <Section
            id="session-now"
            title="Quién tiene qué ahora"
            description="Una reserva dice quién está con una parte del trabajo y hasta cuándo."
          >
            {claims.length ? (
              <>
                {held === 0 && expired > 0 ? (
                  <p className="session-now">
                    Nadie tiene una reserva vigente: las que hay vencieron.
                  </p>
                ) : null}
                <Rows>
                  {claims.map((claim) => {
                    const current = heldNow(claim);
                    const over = claim.status === "ACTIVE" && !current;
                    const owner = principalName(claim.ownerPrincipalId);
                    return (
                      <Row
                        key={claim.id}
                        title={claim.workKey}
                        status={
                          <Status
                            tone={current ? "ok" : over ? "attention" : "quiet"}
                          >
                            {current
                              ? "Reserva vigente"
                              : over
                                ? "Reserva vencida"
                                : codeLabel(claim.status)}
                          </Status>
                        }
                        summary={
                          current
                            ? `Lo tiene ${owner} hasta el ${dateTimeLabel(claim.leaseExpiresAt)}.`
                            : over
                              ? `Lo tenía ${owner} hasta el ${dateTimeLabel(claim.leaseExpiresAt)}. La reserva ya no impide que lo tome otra persona o agente.`
                              : `Lo tuvo ${owner}.`
                        }
                        detail={
                          <TechDetails
                            items={[
                              ["Turno", String(claim.fencingToken)],
                              ["Reservado hasta", claim.leaseExpiresAt],
                              ["Identidad", claim.ownerPrincipalId],
                            ]}
                          />
                        }
                      />
                    );
                  })}
                </Rows>
              </>
            ) : (
              <Empty>Nadie ha reservado trabajo en esta sesión.</Empty>
            )}
          </Section>

          <Section
            id="session-handoffs"
            title="Traspasos"
            description="Lo que escribió quien entregó el trabajo, en ese momento. AKP no registra si después se resolvió."
          >
            {pending.handoffs.length ? (
              <>
                {pending.handoffs.slice(0, 1).map((handoff) => (
                  <Handoff
                    key={handoff.id}
                    handoff={handoff}
                    from={principalName(handoff.fromPrincipalId)}
                    to={receiverName(handoff.toPrincipalId, handoff.toUserId)}
                    latest
                  />
                ))}
                {pending.handoffs.length > 1 ? (
                  <details
                    className="tech"
                    open={
                      pending.openHandoff !== null &&
                      pending.openHandoff.id !== pending.handoffs[0]?.id
                    }
                  >
                    <summary>
                      Traspasos anteriores ({pending.handoffs.length - 1})
                    </summary>
                    {pending.handoffs.slice(1).map((handoff) => (
                      <Handoff
                        key={handoff.id}
                        handoff={handoff}
                        from={principalName(handoff.fromPrincipalId)}
                        to={receiverName(
                          handoff.toPrincipalId,
                          handoff.toUserId,
                        )}
                      />
                    ))}
                  </details>
                ) : null}
              </>
            ) : (
              <Empty>Nadie ha traspasado trabajo en esta sesión.</Empty>
            )}
          </Section>

          <Section
            id="session-questions"
            title="Preguntas y bloqueos registrados aparte"
            description="Los que alguien anotó en la sesión como actividad propia, fuera de un traspaso."
          >
            {pending.recorded.length ? (
              <>
                <Rows>
                  {pending.recorded.map((event) => (
                    <Row
                      key={String(event.id)}
                      title={eventText(event)}
                      status={
                        <Status tone="attention">
                          {eventLabel(event.event_type)}
                        </Status>
                      }
                      meta={[
                        principalName(event.actor_principal_id),
                        dateTimeLabel(event.created_at),
                      ]}
                    />
                  ))}
                </Rows>
                <p className="muted">
                  AKP no registra si se respondieron o se resolvieron.
                </p>
              </>
            ) : (
              <p className="section-body">
                No se registró ninguna pregunta ni bloqueo aparte en la sesión.{" "}
                {handoffLink}
              </p>
            )}
          </Section>

          <Section
            id="session-followups"
            title="Pendientes de la sesión completa"
            description="La lista que se escribe al actualizar el estado de toda la sesión."
          >
            {pending.followUps.length ? (
              <>
                <ul className="session-list">
                  {pending.followUps.map((item, index) => (
                    <li key={index}>{item}</li>
                  ))}
                </ul>
                <p className="muted">
                  AKP no registra cuáles se han terminado.
                </p>
              </>
            ) : (
              <p className="section-body">
                Nadie ha anotado pendientes para la sesión completa.{" "}
                {handoffLink}
              </p>
            )}
          </Section>

          <Section id="session-findings" title="Hallazgos y decisiones">
            {captures.length ? (
              <Rows>
                {captures.map((event) => {
                  const candidate = eventPayload(
                    event.payload,
                  ).decisionWorkflowCandidateId;
                  return (
                    <Row
                      key={String(event.id)}
                      title={
                        typeof candidate === "string" ? (
                          <Link
                            href={`/decisions/${candidate}?sessionId=${session.id}`}
                          >
                            {eventText(event)}
                          </Link>
                        ) : (
                          eventText(event)
                        )
                      }
                      meta={[
                        `${eventLabel(event.event_type)} nº ${event.id}`,
                        principalName(event.actor_principal_id),
                        dateTimeLabel(event.created_at),
                      ]}
                    />
                  );
                })}
              </Rows>
            ) : (
              <Empty>
                No se han registrado hallazgos, artefactos ni decisiones.
              </Empty>
            )}
          </Section>
        </div>

        <div>
          <Section id="session-people" title="Personas">
            {people.length ? (
              <>
                <Rows>
                  {people.map((person) => {
                    const identity = state.principals.find(
                      (principal) =>
                        principal.kind === "HUMAN" &&
                        principal.user_id === person.user_id,
                    );
                    return (
                      <Row
                        key={person.user_id}
                        title={person.display_name}
                        meta={[
                          codeLabel(person.role).replace(/^./u, (letter) =>
                            letter.toUpperCase(),
                          ),
                          `Desde el ${dateTimeLabel(person.joined_at)}`,
                          identity && identity.state !== "ACTIVE"
                            ? `Identidad: ${codeLabel(identity.state).toLowerCase()}`
                            : null,
                        ]}
                      />
                    );
                  })}
                </Rows>
                <TechDetails
                  summary="Identificadores de las personas"
                  items={people.flatMap((person): Array<[string, string]> => {
                    const identity = state.principals.find(
                      (principal) =>
                        principal.kind === "HUMAN" &&
                        principal.user_id === person.user_id,
                    );
                    const name = identity
                      ? principalName(identity.id)
                      : person.display_name;
                    return [
                      [`${name}, usuario`, person.user_id],
                      ...(identity
                        ? [
                            [`${name}, identidad`, identity.id] as [
                              string,
                              string,
                            ],
                          ]
                        : []),
                    ];
                  })}
                />
              </>
            ) : (
              <Empty>No hay personas en esta sesión.</Empty>
            )}
          </Section>

          <Section
            id="session-agents"
            title="Agentes"
            description="Cada uno actúa con su propia identidad y permisos."
          >
            {activeAgents.length ? (
              <Rows>{activeAgents.map(agentRow)}</Rows>
            ) : (
              <Empty>No hay agentes activos en esta sesión.</Empty>
            )}
            {inactiveAgents.length ? (
              <details className="tech">
                <summary>
                  Agentes que ya no actúan ({inactiveAgents.length})
                </summary>
                <Rows>{inactiveAgents.map(agentRow)}</Rows>
              </details>
            ) : null}
            <TechDetails
              summary="Identificadores de los agentes"
              items={agents.map((agent) => [principalName(agent.id), agent.id])}
            />
          </Section>
        </div>
      </div>

      <Section
        id="session-work"
        title="Elementos de trabajo"
        description="Tickets, servicios y cambios de código vinculados a la sesión."
      >
        {workRefs.length ? (
          <Rows>
            {workRefs.map((ref) => (
              <Row
                key={ref.id}
                title={
                  <Link
                    href={
                      ref.workObjectClass === "SERVICE"
                        ? `/services/${ref.id}?sessionId=${session.id}`
                        : `/work/${ref.id}?sessionId=${session.id}`
                    }
                  >
                    {ref.title?.trim() || ref.externalId}
                  </Link>
                }
                meta={[
                  objectClassLabel(ref.workObjectClass),
                  providersLabel([ref.provider]),
                  sourceAuthorityLabel(ref.authority),
                ]}
                detail={
                  <TechDetails
                    items={[
                      ["Identificador en el origen", ref.externalId],
                      ["Tipo en el origen", ref.objectType],
                      ["Versión en el origen", ref.sourceRevision],
                    ]}
                  />
                }
              />
            ))}
          </Rows>
        ) : (
          <Empty>Esta sesión no tiene elementos de trabajo vinculados.</Empty>
        )}

        <details
          className="tech"
          open={providerResponse.objects.length > 0 && !workRefs.length}
        >
          <summary>
            Tickets disponibles para vincular ({providerResponse.objects.length}
            )
          </summary>
          <p>
            Vienen de integraciones de solo lectura, por ejemplo Jira o Linear.
            Vincular uno lo añade a esta sesión como referencia de seguimiento;
            no lo aprueba como conocimiento.
          </p>
          {providerResponse.objects.length ? (
            <Rows>
              {providerResponse.objects.map((item) => {
                const name = item.title?.trim() || item.externalId;
                return (
                  <Row
                    key={`${item.connectorId}:${item.objectId}`}
                    title={
                      item.canonicalUrl ? (
                        <a
                          href={item.canonicalUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {name}
                        </a>
                      ) : (
                        name
                      )
                    }
                    status={
                      <Status
                        tone={
                          ["AVAILABLE", "HEALTHY", "READY"].includes(
                            item.providerHealth,
                          )
                            ? "ok"
                            : "attention"
                        }
                      >
                        Integración:{" "}
                        {providerHealthLabel(item.providerHealth).toLowerCase()}
                      </Status>
                    }
                    meta={[
                      providersLabel([item.provider]),
                      `Visto el ${dateTimeLabel(item.observedAt)}`,
                    ]}
                    detail={
                      <TechDetails
                        items={[
                          ["Tipo en el origen", item.objectType],
                          ["Versión en el origen", item.sourceRevision],
                          ["Último error", item.providerLastErrorCode],
                          ["Estado en el origen", item.lifecycle],
                        ]}
                      />
                    }
                    action={
                      canPropose ? (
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
                      ) : (
                        <span className="muted">
                          Necesitas permiso para proponer conocimiento
                        </span>
                      )
                    }
                  />
                );
              })}
            </Rows>
          ) : (
            <p className="muted">
              No hay tickets de Jira o Linear disponibles en esta base.
            </p>
          )}
        </details>
      </Section>

      <Section id="session-context" title="Conocimiento y registro">
        <dl className="facts">
          <dt>Conocimiento usado</dt>
          <dd>
            <Status tone={context.tone}>{context.label}</Status>
            {contextRevision.changedDimensions.length ? (
              <>
                <br />
                Ha cambiado:{" "}
                {sentenceList(
                  contextRevision.changedDimensions.map(dimensionLabel),
                )}
                .
              </>
            ) : null}
          </dd>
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
          <dt>Contexto usado por el agente</dt>
          <dd>
            {state.contextPackets.length
              ? `Consultó ${quantity(state.contextPackets.length, "paquete de contexto", "paquetes de contexto")}.`
              : "Todavía no consta ninguno."}
          </dd>
          <dt>Recursos que tocó la sesión</dt>
          <dd>
            {session.touchedResources.length ? (
              <ul className="session-list">
                {session.touchedResources.map((item) => (
                  <li key={item}>
                    <code>{item}</code>
                  </li>
                ))}
              </ul>
            ) : (
              "Nadie los anotó al actualizar la sesión."
            )}
          </dd>
        </dl>
        <TechDetails
          summary="Versiones e identificadores"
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
            ["Versión de coordinación", String(session.coordinationVersion)],
            ["Instantánea", String(state.snapshotVersion)],
            [
              "Solo con conexión",
              offlineStatus.unavailableLiveChannels.join(", "),
            ],
            ["Estado de la copia", offlineStatus.status],
            ["Copia calculada el", dateTimeLabel(offlineStatus.capturedAt)],
            ["Borradores en cola", String(offlineStatus.queuedDraftCount)],
          ]}
        />
        {state.contextPackets.length ? (
          <details className="tech">
            <summary>Ver identificadores técnicos del contexto</summary>
            <Rows>
              {state.contextPackets.map((packet, index) => (
                <Row
                  key={packet.id}
                  title={`Paquete ${index + 1}`}
                  meta={[
                    dateTimeLabel(packet.createdAt),
                    packet.objectRefId ? (
                      <Link
                        href={`/work/${packet.objectRefId}?sessionId=${session.id}`}
                      >
                        Elemento de trabajo
                      </Link>
                    ) : null,
                  ]}
                  detail={
                    <TechDetails
                      items={[
                        ["Paquete", packet.id],
                        ["Huella", packet.packetHash],
                        ["Versión del contenido", packet.corpusRevision],
                      ]}
                    />
                  }
                />
              ))}
            </Rows>
          </details>
        ) : null}
        <details className="tech">
          <summary>Historial ({eventWindow.total})</summary>
          {eventWindow.truncated ? (
            <p>
              Se muestran los {eventWindow.returned} movimientos más recientes
              de {eventWindow.total}, versiones {eventWindow.oldestVersion} a{" "}
              {eventWindow.latestVersion}. Los traspasos, preguntas y hallazgos
              anteriores a esos no aparecen en esta página.
            </p>
          ) : null}
          {history.length ? (
            <ol className="timeline">
              {history.map((event) => (
                <li key={String(event.id)}>
                  <span className="timeline-when">
                    {dateTimeLabel(event.created_at)}
                  </span>
                  <span>
                    <strong>{eventLabel(event.event_type)}</strong>
                    <br />
                    {principalName(event.actor_principal_id)}
                  </span>
                  <span className="muted">
                    Versión {event.session_version ?? "sin número"}
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p>No hay movimientos registrados.</p>
          )}
        </details>
        <details className="tech">
          <summary>
            Auditoría{canReadAudit ? ` (${auditResponse.events.length})` : ""}
          </summary>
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
        </details>
      </Section>
    </main>
  );
}
