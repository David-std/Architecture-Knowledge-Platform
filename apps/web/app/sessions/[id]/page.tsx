import Link from "next/link";
import { akp } from "../../../lib/api";
import { codeLabel, dateTimeLabel } from "../../../lib/labels";
import { linkProviderReference } from "./actions";
import {
  eventPayload,
  sessionObjectGroups,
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

function short(value: string | null | undefined): string {
  return value ? value.slice(0, 12) : "—";
}

function scalar(value: unknown): string {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return String(value);
  }
  return "—";
}

function texts(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function claimState(claim: Claim): string {
  return claim.status === "ACTIVE" &&
    new Date(claim.leaseExpiresAt).valueOf() < Date.now()
    ? "Vencido"
    : codeLabel(claim.status);
}

function captureTitle(event: SessionEvent): string {
  const payload = eventPayload(event.payload);
  return scalar(payload.title) !== "—"
    ? scalar(payload.title)
    : scalar(payload.summary) !== "—"
      ? scalar(payload.summary)
      : event.event_type;
}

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
  const grouped = sessionObjectGroups(state.events);
  const principalNames = new Map(
    state.principals.map((principal) => [principal.id, principal.display_name]),
  );
  const personNames = new Map(
    state.participants.map((person) => [person.user_id, person.display_name]),
  );
  // Someone who left the session has no name here; the id still tells them apart.
  const principalName = (id: string | null | undefined) =>
    (id && principalNames.get(id)) || short(id);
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

  return (
    <main>
      <p className="muted">Sesión de trabajo con agentes</p>
      <h1>{state.session.purpose}</h1>
      <p>
        <Link href="/">← Inicio</Link>
      </p>
      {query.notice ? <p className="card">{query.notice}</p> : null}
      {query.error ? (
        <p className="card">
          <strong>No se pudo completar la acción:</strong> {query.error}
        </p>
      ) : null}

      <div className="grid">
        <section className="card">
          <p className="muted">Estado del trabajo</p>
          <p className="metric">{codeLabel(state.session.workStatus)}</p>
          <p>
            Sesión <code>{short(state.session.id)}</code> · tu rol{" "}
            {codeLabel(state.session.role)}
          </p>
          <p>
            <small className="muted">
              Versión de coordinación {state.session.coordinationVersion} ·
              instantánea {state.snapshotVersion}
            </small>
          </p>
          {state.session.outcome ? (
            <p>
              <strong>Resultado:</strong> {state.session.outcome}
            </p>
          ) : null}
        </section>

        <section className="card">
          <p className="muted">Versión del conocimiento usada</p>
          <p className="metric">{codeLabel(state.contextRevision.status)}</p>
          <p>
            Fijada al empezar{" "}
            <code>
              {short(
                state.session.contextRevisionSetHash ??
                  state.contextRevision.pinned?.revisionSetHash,
              )}
            </code>
          </p>
          <p>
            Actual{" "}
            <code>{short(state.contextRevision.current.revisionSetHash)}</code>
          </p>
          {state.contextRevision.changedDimensions.length ? (
            <p>
              Ha cambiado: {state.contextRevision.changedDimensions.join(" · ")}
            </p>
          ) : null}
        </section>

        <section className="card">
          <p className="muted">Copia para trabajar sin conexión</p>
          <p className="metric">
            {state.offlineStatus.stale ? "Desactualizada" : "Al día"}
          </p>
          <p>
            Antigüedad{" "}
            <strong>
              {state.offlineStatus.ageSeconds === null
                ? "desconocida"
                : `${state.offlineStatus.ageSeconds} s`}
            </strong>{" "}
            · borradores en cola {state.offlineStatus.queuedDraftCount}
          </p>
          <p>
            Funciones que solo están disponibles con conexión:{" "}
            {state.offlineStatus.unavailableLiveChannels.join(" · ") || "—"}
          </p>
          <small className="muted">
            Copiada el {dateTimeLabel(state.offlineStatus.capturedAt)} ·{" "}
            {state.offlineStatus.mustRevalidateOnReconnect
              ? "hay que volver a validarla al reconectar"
              : "no hace falta volver a validarla al reconectar"}
          </small>
        </section>

        <section className="card">
          <p className="muted">Actividad mostrada</p>
          <p className="metric">{state.eventWindow.returned}</p>
          <p>
            de {state.eventWindow.total} eventos registrados
            {state.eventWindow.truncated ? " · lista recortada" : ""}
          </p>
          <p>
            versiones {state.eventWindow.oldestVersion ?? "—"} a{" "}
            {state.eventWindow.latestVersion ?? "—"}
          </p>
        </section>
      </div>

      <h2>Agentes y personas</h2>
      <div className="grid">
        <section className="card">
          <h3>Personas en la sesión</h3>
          {state.participants.length ? (
            <ul>
              {state.participants.map((participant) => (
                <li key={participant.user_id}>
                  <strong>{participant.display_name}</strong> ·{" "}
                  {codeLabel(participant.role)}
                  <br />
                  <small className="muted">
                    se unió el {dateTimeLabel(participant.joined_at)}
                  </small>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No hay personas en esta sesión.</p>
          )}
        </section>

        <section className="card">
          <h3>Identidades que actúan</h3>
          <p className="muted">
            Cada persona y cada agente actúa con su propia identidad y permisos.
          </p>
          {state.principals.length ? (
            <ul>
              {state.principals.map((principal) => (
                <li key={principal.id}>
                  <strong>{principal.display_name}</strong>{" "}
                  <span className="badge">{codeLabel(principal.kind)}</span>{" "}
                  <span className="badge">{codeLabel(principal.state)}</span>
                  <br />
                  <small className="muted">
                    {principal.parent_principal_id
                      ? `actúa en nombre de ${principalName(principal.parent_principal_id)} · `
                      : ""}
                    id {short(principal.id)}
                  </small>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No hay identidades registradas.</p>
          )}
        </section>
      </div>

      <h2>Elementos de trabajo</h2>
      <section className="card">
        {workRefs.length ? (
          <table className="stack-table">
            <thead>
              <tr>
                <th>Elemento</th>
                <th>Tipo</th>
                <th>Herramienta</th>
                <th>Autoridad</th>
                <th>Versión</th>
              </tr>
            </thead>
            <tbody>
              {workRefs.map((ref) => (
                <tr key={ref.id}>
                  <td data-label="Elemento">
                    <Link
                      href={
                        ref.workObjectClass === "SERVICE"
                          ? `/services/${ref.id}?sessionId=${state.session.id}`
                          : `/work/${ref.id}?sessionId=${state.session.id}`
                      }
                    >
                      {ref.title?.trim() || ref.externalId}
                    </Link>
                    <br />
                    <small className="muted">{ref.objectType}</small>
                  </td>
                  <td data-label="Tipo">{ref.workObjectClass}</td>
                  <td data-label="Herramienta">{ref.provider}</td>
                  <td data-label="Autoridad">{ref.authority}</td>
                  <td data-label="Versión">
                    <code>{short(ref.sourceRevision)}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">
            Esta sesión no tiene tickets, servicios ni otros elementos de
            trabajo vinculados.
          </p>
        )}
      </section>

      <h2>Tickets disponibles para vincular</h2>
      <section className="card">
        <p className="muted">
          Vienen de integraciones de solo lectura (por ejemplo, Jira o Linear).
          Vincular uno lo añade a esta sesión como referencia de seguimiento; no
          lo aprueba como conocimiento.
        </p>
        {providerResponse.objects.length ? (
          <table className="stack-table">
            <thead>
              <tr>
                <th>Elemento</th>
                <th>Herramienta</th>
                <th>Versión</th>
                <th>Estado de la integración</th>
                <th>Visto</th>
                <th>Vincular</th>
              </tr>
            </thead>
            <tbody>
              {providerResponse.objects.map((item) => (
                <tr key={`${item.connectorId}:${item.objectId}`}>
                  <td data-label="Elemento">
                    {item.canonicalUrl ? (
                      <a
                        href={item.canonicalUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {item.title?.trim() || item.externalId}
                      </a>
                    ) : (
                      item.title?.trim() || item.externalId
                    )}
                    <br />
                    <small className="muted">{item.objectType}</small>
                  </td>
                  <td data-label="Herramienta">{item.provider}</td>
                  <td data-label="Versión">
                    <code>{short(item.sourceRevision)}</code>
                  </td>
                  <td data-label="Estado de la integración">
                    <span className="badge">{item.providerHealth}</span>
                    {item.providerLastErrorCode ? (
                      <>
                        <br />
                        <small>{item.providerLastErrorCode}</small>
                      </>
                    ) : null}
                  </td>
                  <td data-label="Visto">{item.observedAt}</td>
                  <td data-label="Vincular">
                    {canPropose ? (
                      <form action={linkProviderReference}>
                        <input
                          type="hidden"
                          name="sessionId"
                          value={state.session.id}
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
                        <button type="submit">Vincular a la sesión</button>
                      </form>
                    ) : (
                      <span className="muted">
                        Necesitas permiso para proponer conocimiento
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">
            No hay tickets de Jira o Linear disponibles en este vault.
          </p>
        )}
      </section>

      <h2>Trabajo reclamado</h2>
      <section className="card">
        <p className="muted">
          Qué parte del trabajo ha reservado cada agente o persona y hasta
          cuándo.
        </p>
        {state.claims.length ? (
          <table className="stack-table">
            <thead>
              <tr>
                <th>Trabajo</th>
                <th>Reservado por</th>
                <th>Estado</th>
                <th>Turno</th>
                <th>Reservado hasta</th>
              </tr>
            </thead>
            <tbody>
              {state.claims.map((claim) => (
                <tr key={claim.id}>
                  <td data-label="Trabajo">
                    <code>{claim.workKey}</code>
                  </td>
                  <td data-label="Reservado por">
                    {principalName(claim.ownerPrincipalId)}
                    <br />
                    <small className="muted">
                      id {short(claim.ownerPrincipalId)}
                    </small>
                  </td>
                  <td data-label="Estado">{claimState(claim)}</td>
                  <td data-label="Turno">{claim.fencingToken}</td>
                  <td data-label="Reservado hasta">
                    {dateTimeLabel(claim.leaseExpiresAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">Nadie ha reclamado trabajo en esta sesión.</p>
        )}
      </section>

      <h2>Hallazgos, traspasos y bloqueos</h2>
      <div className="grid">
        <section className="card">
          <h3>Hallazgos y decisiones registrados</h3>
          {grouped.captures.length ? (
            <ul>
              {grouped.captures.map((event) => {
                const payload = eventPayload(event.payload);
                const decisionId =
                  typeof payload.decisionWorkflowCandidateId === "string"
                    ? payload.decisionWorkflowCandidateId
                    : null;
                return (
                  <li key={String(event.id)}>
                    <span className="badge">{codeLabel(event.event_type)}</span>{" "}
                    {decisionId ? (
                      <Link
                        href={`/decisions/${decisionId}?sessionId=${state.session.id}`}
                      >
                        {captureTitle(event)}
                      </Link>
                    ) : (
                      captureTitle(event)
                    )}
                    <br />
                    <small className="muted">
                      {principalName(event.actor_principal_id)} · evento{" "}
                      {event.id}
                    </small>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="muted">
              No se han registrado hallazgos, artefactos ni decisiones.
            </p>
          )}
        </section>

        <section className="card">
          <h3>Traspasos</h3>
          {grouped.handoffs.length ? (
            <ul>
              {grouped.handoffs.map((event) => {
                const payload = eventPayload(event.payload);
                const toUser =
                  typeof payload.toUserId === "string"
                    ? personNames.get(payload.toUserId)
                    : undefined;
                const recipient =
                  (typeof payload.toPrincipalId === "string"
                    ? principalNames.get(payload.toPrincipalId)
                    : undefined) ??
                  toUser ??
                  "alguien que ya no está en la sesión";
                const details = [
                  ["Hecho", texts(payload.completed)],
                  ["Falta", texts(payload.remaining)],
                  ["Bloqueos", texts(payload.blockers)],
                  ["Preguntas", texts(payload.questions)],
                ] as const;
                return (
                  <li key={String(event.id)}>
                    <p>
                      De{" "}
                      <strong>{principalName(event.actor_principal_id)}</strong>{" "}
                      a <strong>{recipient}</strong>
                      {typeof payload.workKey === "string" ? (
                        <>
                          {" "}
                          · <code>{payload.workKey}</code>
                        </>
                      ) : null}
                    </p>
                    <p>{scalar(payload.summary)}</p>
                    {details.map(([label, items]) =>
                      items.length ? (
                        <p key={label}>
                          <strong>{label}:</strong> {items.join(" · ")}
                        </p>
                      ) : null,
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="muted">No hay traspasos.</p>
          )}
        </section>

        <section className="card">
          <h3>Preguntas y bloqueos</h3>
          {grouped.blockers.length ? (
            <ul>
              {grouped.blockers.map((event) => {
                const payload = eventPayload(event.payload);
                return (
                  <li key={String(event.id)}>
                    <span className="badge">{codeLabel(event.event_type)}</span>{" "}
                    {scalar(payload.summary) !== "—"
                      ? scalar(payload.summary)
                      : scalar(payload.message)}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="muted">No hay preguntas ni bloqueos.</p>
          )}
        </section>
      </div>

      <h2>Pendientes y recursos usados</h2>
      <div className="grid">
        <section className="card">
          <h3>Pendientes</h3>
          {state.session.followUps.length ? (
            <ul>
              {state.session.followUps.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          ) : (
            <p className="muted">No hay pendientes registrados.</p>
          )}
        </section>
        <section className="card">
          <h3>Recursos que tocó la sesión</h3>
          {state.session.touchedResources.length ? (
            <ul>
              {state.session.touchedResources.map((item) => (
                <li key={item}>
                  <code>{item}</code>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No se registraron recursos.</p>
          )}
        </section>
        <section className="card">
          <h3>Contexto usado por el agente</h3>
          {state.contextPackets.length ? (
            <>
              <p>
                El agente consultó {state.contextPackets.length}{" "}
                {state.contextPackets.length === 1
                  ? "paquete de contexto"
                  : "paquetes de contexto"}{" "}
                en esta sesión.
              </p>
              <details>
                <summary>Ver identificadores técnicos del contexto</summary>
                <ul>
                  {state.contextPackets.map((packet) => (
                    <li key={packet.id}>
                      paquete <code>{short(packet.id)}</code>
                      {packet.objectRefId ? (
                        <>
                          {" · "}
                          <Link
                            href={`/work/${packet.objectRefId}?sessionId=${state.session.id}`}
                          >
                            elemento de trabajo {short(packet.objectRefId)}
                          </Link>
                        </>
                      ) : null}
                      <br />
                      <small className="muted">
                        huella {short(packet.packetHash)} · versión del corpus{" "}
                        {short(packet.corpusRevision)} · {packet.createdAt}
                      </small>
                    </li>
                  ))}
                </ul>
              </details>
            </>
          ) : (
            <p className="muted">
              Todavía no hay contexto registrado para esta sesión.
            </p>
          )}
        </section>
      </div>

      <h2>Historial de la sesión</h2>
      <section className="card">
        {state.events.length ? (
          <table className="stack-table">
            <thead>
              <tr>
                <th>Versión</th>
                <th>Tipo</th>
                <th>Identidad</th>
                <th>Fecha</th>
              </tr>
            </thead>
            <tbody>
              {state.events.map((event) => (
                <tr key={String(event.id)}>
                  <td data-label="Versión">{event.session_version ?? "—"}</td>
                  <td data-label="Tipo">{codeLabel(event.event_type)}</td>
                  <td data-label="Identidad">
                    {principalName(event.actor_principal_id)}
                  </td>
                  <td data-label="Fecha">{dateTimeLabel(event.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No hay eventos registrados.</p>
        )}
      </section>

      <h2>Auditoría</h2>
      <section className="card">
        {!canReadAudit ? (
          <p className="muted">
            Para ver la auditoría necesitas permiso de administración sobre todo
            este espacio.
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
                  <td data-label="Acción">{event.action}</td>
                  <td data-label="Identidad">
                    {principalName(event.principal_id)}
                  </td>
                  <td data-label="Usuario">
                    {(event.actor_id && personNames.get(event.actor_id)) ||
                      short(event.actor_id)}
                  </td>
                  <td data-label="Fecha">{dateTimeLabel(event.created_at)}</td>
                  <td data-label="Traza">
                    <code>{short(event.trace_id)}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">
            No hay acciones de auditoría para esta sesión.
          </p>
        )}
      </section>
    </main>
  );
}
