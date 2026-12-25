import { Field } from "../../components/field";
import { Drawer } from "../../components/drawer";
import { t } from "../../../lib/i18n";
import { InBase } from "../../components/base-menu";
import { Help } from "../../components/help";
import Link from "next/link";
import { Notice, PageHeader, Status } from "../../components/ui";
import { akp, akpOptional, akpPage } from "../../../lib/api";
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
import { addPerson, linkProviderReference } from "./actions";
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
  return t("Registrado sin texto");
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
      ? t("alguien que no consta")
      : toPrincipalId && known.has(toPrincipalId)
        ? principalName(toPrincipalId)
        : ((toUserId && personNames.get(toUserId)) ??
          t("alguien que ya no está en la sesión"));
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

  const candidates =
    session.role === "OWNER"
      ? ((
          await akpOptional<{
            people: Array<{ userId: string; displayName: string }>;
          }>(`/v1/sessions/${encodeURIComponent(id)}/candidates`)
        )?.people ?? [])
      : [];

  const work = sessionState(session.workStatus);
  const context = contextState(contextRevision.status);
  const people = state.participants;
  const agents = state.principals.filter(
    (principal) => principal.kind !== "HUMAN",
  );
  const activeAgents = agents.filter((agent) => agent.state === "ACTIVE");
  const inactiveAgents = agents.filter((agent) => agent.state !== "ACTIVE");
  const claims = [...state.claims].sort(byNewest);
  const handoffText = openHandoffText(pending);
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
      return t`Traspasó ${workKey || t("trabajo")} a ${receiverName(handoff.toPrincipalId, handoff.toUserId)}`;
    if (
      ["FINDING", "ARTIFACT", "DECISION_CANDIDATE"].includes(event.event_type)
    )
      return t`${eventLabel(event.event_type)} nº ${event.id}`;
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
      <InBase id={state.session.vaultId} />
      <PageHeader
        title={session.purpose}
        state={
          <>
            <Status tone={work.tone}>{work.label}</Status>
            <span>{quantity(people.length, t("persona"), t("personas"))}</span>
            <span>
              {quantity(
                activeAgents.length,
                t("agente activo"),
                t("agentes activos"),
              )}
            </span>
            <span>
              {t("Tu papel: ")}
              {codeLabel(session.role)}
            </span>
          </>
        }
        actions={
          <Link className="button" href={`/decisions?sessionId=${session.id}`}>
            {t("Decisiones de la sesión")}
          </Link>
        }
      />
      <ActionResult notice={query.notice} error={query.error} />
      <ContextNotice
        status={contextRevision.status}
        sessionId={session.id}
        back={`/sessions/${session.id}`}
      />
      {session.outcome ? (
        <Notice tone="ok" title={t("Resultado")}>
          <p>{session.outcome}</p>
        </Notice>
      ) : null}

      <div className="columns session">
        <div>
          <section aria-labelledby="session-handoffs">
            <h2 className="quiet-title" id="session-handoffs">
              {t("Traspasos")}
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
                    <summary>
                      {t("Traspasos anteriores (")}
                      {earlier.length})
                    </summary>
                    {earlier.map((handoff) => showHandoff(handoff, false))}
                  </details>
                ) : null}
              </>
            ) : (
              <p className="muted">
                {t("Nadie ha traspasado trabajo en esta sesión.")}
              </p>
            )}
          </section>

          {pending.recorded.length || pending.followUps.length ? (
            <div className="session-scopes">
              <section aria-labelledby="session-questions">
                <div className="with-help">
                  <h2 id="session-questions">
                    {t("Preguntas y bloqueos aparte")}
                  </h2>
                  <Help about={t("las preguntas y bloqueos aparte")}>
                    {t(
                      "Los que alguien registró en la sesión fuera de un traspaso. AKP no registra si se respondieron o se resolvieron.",
                    )}
                  </Help>
                </div>
                {pending.recorded.length ? (
                  <>
                    <ul>
                      {pending.recorded.map((event) => (
                        <li key={String(event.id)}>
                          {eventText(event)}
                          <span>
                            {eventLabel(event.event_type)}
                            {t(" de")} {principalName(event.actor_principal_id)}
                            , {dateTimeLabel(event.created_at)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <p>{t("Ninguna.")}</p>
                )}
              </section>
              <section aria-labelledby="session-followups">
                <div className="with-help">
                  <h2 id="session-followups">{t("Pendientes de la sesión")}</h2>
                  <Help about={t("los pendientes de la sesión")}>
                    {t(
                      "Los que alguien anotó para toda la sesión, aparte de los traspasos. AKP no registra cuáles se terminaron.",
                    )}
                  </Help>
                </div>
                {pending.followUps.length ? (
                  <>
                    <ul>
                      {pending.followUps.map((item, index) => (
                        <li key={index}>{item}</li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <p>{t("Ninguno.")}</p>
                )}
              </section>
            </div>
          ) : null}

          {captures.length ? (
            <section className="section" aria-labelledby="session-findings">
              <h2 id="session-findings">{t("Hallazgos y decisiones")}</h2>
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
                        {eventLabel(event.event_type)} nº {event.id}
                        {t(" de")} {principalName(event.actor_principal_id)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          {workRefs.length || providerResponse.objects.length ? (
            <section className="section" aria-labelledby="session-work">
              <h2 id="session-work">{t("Elementos de trabajo")}</h2>
              {workRefs.length ? (
                <table className="stack-table">
                  <thead>
                    <tr>
                      <th>{t("Elemento")}</th>
                      <th>{t("Tipo")}</th>
                      <th>{t("Herramienta")}</th>
                      <th>{t("Autoridad")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {workRefs.map((ref) => (
                      <tr key={ref.id}>
                        <td data-label={t("Elemento")}>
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
                        <td data-label={t("Tipo")}>
                          {objectClassLabel(ref.workObjectClass)}
                        </td>
                        <td data-label={t("Herramienta")}>
                          {providersLabel([ref.provider])}
                        </td>
                        <td data-label={t("Autoridad")}>
                          {sourceAuthorityLabel(ref.authority)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="muted">
                  {t("Todavía no hay ninguno vinculado.")}
                </p>
              )}
              {providerResponse.objects.length ? (
                <details className="tech" open={!workRefs.length}>
                  <summary>
                    {t("Tickets disponibles para vincular (")}
                    {providerResponse.objects.length})
                  </summary>
                  <p>
                    {t(
                      "Vienen de integraciones de solo lectura. Vincular uno lo añade a esta sesión como referencia de seguimiento; no lo aprueba como conocimiento.",
                    )}
                    {canPropose
                      ? ""
                      : t(
                          " Para vincularlos necesitas permiso para proponer cambios.",
                        )}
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
                            {providersLabel([item.provider])}
                            {t(", visto el")} {dateTimeLabel(item.observedAt)}
                            {t(". Integración:")}{" "}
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
                                aria-label={t`Vincular a la sesión: ${name}`}
                              >
                                {t("Vincular a la sesión")}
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

          <section className="section" aria-labelledby="session-activity">
            <h2 id="session-activity">{t("Actividad")}</h2>
            {eventWindow.truncated ? (
              <p className="muted">
                {t("Se muestran los ")}
                {eventWindow.returned}
                {t(" movimientos más recientes de ")}
                {eventWindow.total}
                {t(
                  ". Los traspasos, preguntas y hallazgos anteriores a esos no aparecen en esta página.",
                )}
              </p>
            ) : null}
            {history.length ? (
              <>
                {timeline(history.slice(0, ACTIVITY_AT_FIRST))}
                {history.length > ACTIVITY_AT_FIRST ? (
                  <details className="tech">
                    <summary>
                      {t("Actividad anterior (")}
                      {history.length - ACTIVITY_AT_FIRST})
                    </summary>
                    {timeline(history.slice(ACTIVITY_AT_FIRST))}
                  </details>
                ) : null}
                <p className="muted">{t("Horas en UTC.")}</p>
              </>
            ) : (
              <p className="muted">{t("No hay movimientos registrados.")}</p>
            )}
          </section>
        </div>

        <aside className="aside" aria-label={t("Quién participa")}>
          <section aria-labelledby="session-now">
            <div className="with-help">
              <h2 id="session-now">{t("Quién tiene qué ahora")}</h2>
              <Help about={t("quién tiene qué ahora")}>
                {t(
                  "Una reserva vencida ya no impide que otra persona o agente tome el trabajo.",
                )}
              </Help>
            </div>
            {claims.length ? (
              <>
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
                            ? t("Reserva vigente")
                            : over
                              ? t("Reserva vencida")
                              : codeLabel(claim.status)}
                        </Status>
                        <span>
                          {current
                            ? t`Lo tiene ${owner} hasta el ${dateTimeLabel(claim.leaseExpiresAt)}.`
                            : over
                              ? t`Lo tenía ${owner} hasta el ${dateTimeLabel(claim.leaseExpiresAt)}.`
                              : t`Lo tuvo ${owner}.`}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </>
            ) : (
              <p className="muted">{t("Nadie ha reservado trabajo.")}</p>
            )}
          </section>

          <section aria-labelledby="session-people">
            <h2 id="session-people">{t("Personas")}</h2>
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
              <p className="muted">{t("No hay personas en esta sesión.")}</p>
            )}
            {candidates.length ? (
              <Drawer
                label={t("Añadir a una persona")}
                icon="add"
                className="button"
              >
                <form action={addPerson} className="work-form">
                  <input type="hidden" name="sessionId" value={session.id} />
                  <Field label={t("Persona")}>
                    <select name="userId" required defaultValue="">
                      <option value="">{t("Elige a una persona")}</option>
                      {candidates.map(({ userId, displayName }) => (
                        <option key={userId} value={userId}>
                          {displayName}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <button type="submit" className="button-primary">
                    {t("Añadir")}
                  </button>
                </form>
              </Drawer>
            ) : null}
          </section>

          <section aria-labelledby="session-agents">
            <h2 id="session-agents">{t("Agentes activos")}</h2>
            {activeAgents.length ? (
              <ul className="side-people">
                {activeAgents.map((agent) => (
                  <li key={agent.id}>
                    <strong>{agent.display_name}</strong>
                    <span>
                      {agent.parent_principal_id
                        ? t`en nombre de ${principalName(agent.parent_principal_id)}`
                        : codeLabel(agent.kind).toLowerCase()}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">{t("Ninguno.")}</p>
            )}
            {inactiveAgents.length ? (
              <p className="muted">
                {quantity(
                  inactiveAgents.length,
                  t("agente más ya no actúa"),
                  t("agentes más ya no actúan"),
                )}
              </p>
            ) : null}
          </section>
        </aside>
      </div>

      <Records>
        <Record title={t("Conocimiento y copia")}>
          <dl>
            <div>
              <dt>{t("Conocimiento usado")}</dt>
              <dd>
                <Status tone={context.tone}>{context.label}</Status>
                {contextRevision.changedDimensions.length ? (
                  <>
                    <br />
                    {t("Cambió:")}{" "}
                    {sentenceList(
                      contextRevision.changedDimensions.map(dimensionLabel),
                    )}
                    .
                  </>
                ) : null}
              </dd>
            </div>
            <div>
              <dt>{t("Copia para trabajar sin conexión")}</dt>
              <dd>
                <Status tone={offlineStatus.stale ? "attention" : "ok"}>
                  {offlineStatus.stale ? t("Desactualizada") : t("Al día")}
                </Status>
                <br />
                {t("Antigüedad:")}{" "}
                {offlineStatus.ageSeconds === null
                  ? t("desconocida")
                  : durationLabel(offlineStatus.ageSeconds)}
                .{" "}
                {offlineStatus.queuedDraftCount
                  ? t`${quantity(offlineStatus.queuedDraftCount, t("borrador espera"), t("borradores esperan"))} para enviarse.`
                  : t("Ningún borrador espera para enviarse.")}{" "}
                {offlineStatus.mustRevalidateOnReconnect
                  ? t("Al reconectar hay que volver a validarla.")
                  : t("Al reconectar no hace falta volver a validarla.")}
              </dd>
            </div>
            <div>
              <dt>{t("Contexto usado por el agente")}</dt>
              <dd>
                {state.contextPackets.length
                  ? t`Consultó ${quantity(state.contextPackets.length, t("paquete de contexto"), t("paquetes de contexto"))}.`
                  : t("Todavía no consta ninguno.")}
              </dd>
            </div>
            <div>
              <dt>{t("Recursos que tocó la sesión")}</dt>
              <dd>
                {session.touchedResources.length ? (
                  <code>{session.touchedResources.join(", ")}</code>
                ) : (
                  t("Nadie los anotó al actualizar la sesión.")
                )}
              </dd>
            </div>
          </dl>
        </Record>
        <Record
          title={t("Versiones")}
          items={[
            [t("Sesión"), session.id],
            [
              t("Versión fijada al empezar"),
              session.contextRevisionSetHash ??
                contextRevision.pinned?.revisionSetHash,
            ],
            [t("Versión actual"), contextRevision.current.revisionSetHash],
            [
              t("Partes que cambiaron"),
              contextRevision.changedDimensions.join(", "),
            ],
            [
              t("Versión de coordinación e instantánea"),
              `${session.coordinationVersion}, ${state.snapshotVersion}`,
            ],
            [
              t("Solo con conexión"),
              offlineStatus.unavailableLiveChannels.join(", "),
            ],
            [
              t("Copia"),
              t`${offlineStatus.status}, calculada el ${dateTimeLabel(offlineStatus.capturedAt)}`,
            ],
            [
              t("Movimientos"),
              t`${eventWindow.returned} de ${eventWindow.total}, versiones ${eventWindow.oldestVersion ?? t("sin número")} a ${eventWindow.latestVersion ?? t("sin número")}`,
            ],
          ]}
        />
        <Record
          title={t("Personas")}
          items={people.flatMap((person): Array<[string, string]> => {
            const identity = state.principals.find(
              (principal) =>
                principal.kind === "HUMAN" &&
                principal.user_id === person.user_id,
            );
            return [
              [
                t`${person.display_name}, desde el ${dateTimeLabel(person.joined_at)}`,
                person.user_id,
              ],
              ...(identity
                ? [
                    [
                      t`${person.display_name}, identidad ${codeLabel(identity.state).toLowerCase()}`,
                      identity.id,
                    ] as [string, string],
                  ]
                : []),
            ];
          })}
        />
        <Record
          title={t("Agentes")}
          items={agents.map((agent) => [
            `${agent.display_name}, ${codeLabel(agent.state).toLowerCase()}${
              agent.parent_principal_id
                ? t`, en nombre de ${principalName(agent.parent_principal_id)}`
                : ""
            }`,
            agent.id,
          ])}
        />
        <Record
          title={t("Reservas")}
          items={claims.map((claim) => [
            t`${claim.workKey}, turno ${claim.fencingToken}, hasta ${claim.leaseExpiresAt}`,
            claim.ownerPrincipalId,
          ])}
        />
        <Record
          title={t("Elementos vinculados")}
          items={workRefs.map((ref) => [
            `${ref.title?.trim() || ref.externalId} (${ref.objectType})`,
            `${ref.externalId}${ref.sourceRevision ? t`, versión ${ref.sourceRevision}` : ""}`,
          ])}
        >
          {workRefs.length ? null : (
            <p className="muted">
              {t("No hay tickets, servicios ni cambios de código vinculados")}
              {providerResponse.objects.length
                ? "."
                : t(", ni tickets disponibles para vincular en esta base.")}
            </p>
          )}
        </Record>
        <Record
          title={t("Tickets disponibles")}
          items={providerResponse.objects.map((item) => [
            `${item.title?.trim() || item.externalId} (${item.objectType}, ${item.lifecycle})`,
            t`${item.externalId}, versión ${item.sourceRevision}${item.providerLastErrorCode ? t`, último error ${item.providerLastErrorCode}` : ""}`,
          ])}
        />
        {state.contextPackets.length ? (
          <Record title={t("Paquetes de contexto")}>
            <table className="stack-table">
              <thead>
                <tr>
                  <th>{t("Paquete")}</th>
                  <th>{t("Huella")}</th>
                  <th>{t("Versión del contenido")}</th>
                  <th>{t("Sobre")}</th>
                  <th>{t("Fecha")}</th>
                </tr>
              </thead>
              <tbody>
                {state.contextPackets.map((packet) => (
                  <tr key={packet.id}>
                    <td data-label={t("Paquete")}>
                      <code>{packet.id}</code>
                    </td>
                    <td data-label={t("Huella")}>
                      <code>{packet.packetHash}</code>
                    </td>
                    <td data-label={t("Versión del contenido")}>
                      <code>{packet.corpusRevision}</code>
                    </td>
                    <td data-label={t("Sobre")}>
                      {packet.objectRefId ? (
                        <Link
                          href={`/work/${packet.objectRefId}?sessionId=${session.id}`}
                        >
                          {t("Elemento de trabajo")}
                        </Link>
                      ) : (
                        t("Toda la sesión")
                      )}
                    </td>
                    <td data-label={t("Fecha")}>
                      {dateTimeLabel(packet.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Record>
        ) : null}
        <Record title={t("Auditoría")}>
          {!canReadAudit ? (
            <p>
              {t(
                "Para ver la auditoría necesitas permiso de administración sobre todo este espacio.",
              )}
            </p>
          ) : auditResponse.events.length ? (
            <table className="stack-table">
              <thead>
                <tr>
                  <th>{t("Acción")}</th>
                  <th>{t("Identidad")}</th>
                  <th>{t("Usuario")}</th>
                  <th>{t("Fecha")}</th>
                  <th>{t("Traza")}</th>
                </tr>
              </thead>
              <tbody>
                {auditResponse.events.map((event) => (
                  <tr key={String(event.id)}>
                    <td data-label={t("Acción")}>
                      <code>{event.action}</code>
                    </td>
                    <td data-label={t("Identidad")}>
                      {principalName(event.principal_id)}
                    </td>
                    <td data-label={t("Usuario")}>
                      {(event.actor_id && personNames.get(event.actor_id)) ||
                        (event.actor_id ? (
                          <code>{event.actor_id}</code>
                        ) : (
                          t("Sin indicar")
                        ))}
                    </td>
                    <td data-label={t("Fecha")}>
                      {dateTimeLabel(event.created_at)}
                    </td>
                    <td data-label={t("Traza")}>
                      <code>{event.trace_id ?? t("Sin traza")}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p>{t("No hay acciones de auditoría para esta sesión.")}</p>
          )}
        </Record>
      </Records>
    </main>
  );
}
