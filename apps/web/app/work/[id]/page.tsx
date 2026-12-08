import Link from "next/link";
import { notFound } from "next/navigation";
import { akp } from "../../../lib/api";
import {
  compareDependencyPerspectives,
  externalRefVerification,
  perspectiveStatusLabel,
  relatedObjectId,
  relationDirection,
  relationDirectionLabel,
  type WorkActivity,
} from "./work-object";

type ExternalRef = {
  id: string;
  spaceId: string;
  vaultId: string;
  sessionId: string | null;
  provider: string;
  objectType: string;
  externalId: string;
  canonicalUrl: string | null;
  sourceRevision: string | null;
  title: string | null;
  authority: string;
  workObjectClass: string | null;
  owners: string[];
  metadata: Record<string, unknown>;
  observedAt: string;
  updatedAt: string;
};

type Activity = WorkActivity & {
  sessionId: string | null;
  actorPrincipalId: string | null;
  actorExternalId: string | null;
  occurredAt: string;
  recordedAt: string;
  sourceSystem: string;
  relationKind: string | null;
  evidenceRefs: string[];
  payload: Record<string, unknown>;
};

type Claim = {
  id: string;
  workKey: string;
  objectRefId: string | null;
  ownerPrincipalId: string;
  status: string;
  fencingToken: number;
  leaseExpiresAt: string;
};

type ContextPacketSummary = {
  id: string;
  objectRefId: string | null;
  packetHash: string;
  corpusRevision: string;
  createdAt: string;
};

type SessionEvent = {
  id: string | number;
  event_type: string;
  claim_id: string | null;
  actor_principal_id: string | null;
  payload: Record<string, unknown>;
  created_at: string;
};

type Decision = {
  id: string;
  title: string;
  status: string;
  reviewId: string | null;
  reviewStatus: string | null;
  publishedRevision: string | null;
};

type SessionState = {
  session: {
    id: string;
    purpose: string;
    workStatus: string;
    contextRevisionSetHash: string | null;
  };
  claims: Claim[];
  contextPackets: ContextPacketSummary[];
  events: SessionEvent[];
  contextRevision: {
    status: string;
  };
};

function short(value: string | null | undefined): string {
  return value ? value.slice(0, 12) : "—";
}

function display(value: unknown): string {
  if (typeof value === "string") return value || "—";
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    value === null
  ) {
    return String(value ?? "—");
  }
  if (value === undefined) return "—";
  return JSON.stringify(value);
}

function title(ref: ExternalRef | undefined, fallback: string): string {
  return ref?.title?.trim() || ref?.externalId || fallback;
}

export default async function WorkObjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ sessionId?: string }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  if (!query.sessionId) notFound();
  const sessionId = query.sessionId;

  const [refsResponse, activityResponse, state, decisionsResponse] =
    await Promise.all([
      akp<{ refs: ExternalRef[] }>(
        `/v1/sessions/${encodeURIComponent(sessionId)}/external-refs`,
      ),
      akp<{ events: Activity[] }>(
        `/v1/sessions/${encodeURIComponent(sessionId)}/activity?objectRefId=${encodeURIComponent(id)}&limit=200`,
      ),
      akp<SessionState>(`/v1/sessions/${encodeURIComponent(sessionId)}/state`),
      akp<{ decisions: Decision[] }>(
        `/v1/sessions/${encodeURIComponent(sessionId)}/decisions?objectRefId=${encodeURIComponent(id)}`,
      ),
    ]);

  const object = refsResponse.refs.find((ref) => ref.id === id);
  if (!object) notFound();
  const verification = externalRefVerification(object);

  const byId = new Map(refsResponse.refs.map((ref) => [ref.id, ref]));
  const relational = activityResponse.events.filter(
    (event) => relatedObjectId(event, object.id) !== null,
  );
  const objectClaims = state.claims.filter(
    (claim) => claim.objectRefId === object.id,
  );
  const contextPackets = state.contextPackets.filter(
    (packet) => packet.objectRefId === object.id,
  );
  const claimIds = new Set(objectClaims.map((claim) => claim.id));
  const findings = state.events.filter(
    (event) =>
      event.event_type === "FINDING" &&
      Boolean(event.claim_id) &&
      claimIds.has(String(event.claim_id)),
  );
  const terminalActivity = activityResponse.events.filter((event) =>
    ["RESOLVED", "CLOSED"].includes(event.action),
  );
  const relatedObjects = relational.flatMap((event) => {
    const relatedId = relatedObjectId(event, object.id);
    const related = relatedId ? byId.get(relatedId) : undefined;
    return related ? [{ event, related }] : [];
  });
  const linkedCode = relatedObjects.filter(({ related }) =>
    [
      "PULL_REQUEST",
      "CODE_REVIEW",
      "REPOSITORY",
      "BUILD",
      "DEPLOYMENT",
      "TEST_RUN",
    ].includes(String(related.workObjectClass)),
  );
  const isService = object.workObjectClass === "SERVICE";
  const serviceDependencies = relatedObjects.filter(
    ({ event }) => event.relationKind === "DEPENDS_ON",
  );
  const dependencyComparison = compareDependencyPerspectives(
    serviceDependencies.map(({ event, related }) => ({
      relatedId: related.id,
      derivation: event.derivation,
    })),
  );
  const serviceRepositories = relatedObjects.filter(
    ({ event }) => event.relationKind === "CODE_REPOSITORY",
  );
  const serviceIncidents = relatedObjects.filter(
    ({ event }) => event.relationKind === "INCIDENT",
  );
  const serviceRules = relatedObjects.filter(
    ({ event }) => event.relationKind === "RULE",
  );
  const runtimeObservations = activityResponse.events.filter(
    (event) =>
      !event.targetRefId &&
      ["DEPLOYED", "ROLLED_BACK", "UPDATED", "ESCALATED"].includes(
        event.action,
      ),
  );
  const activeClaims = objectClaims.filter(
    (claim) =>
      claim.status === "ACTIVE" &&
      new Date(claim.leaseExpiresAt).getTime() > Date.now(),
  );

  return (
    <main>
      <p className="muted">
        {isService ? "Servicio" : "Elemento de trabajo"} · sesión de trabajo
      </p>
      <h1>{title(object, object.id)}</h1>
      <p>
        <Link href={`/sessions/${sessionId}`}>
          ← Sesión: {state.session.purpose}
        </Link>
      </p>

      <div className="grid">
        <section className="card">
          <p className="muted">Qué es</p>
          <p className="metric">{object.workObjectClass ?? "REFERENCE"}</p>
          <p>
            {object.provider} · {object.objectType} ·{" "}
            <code>{object.externalId}</code>
          </p>
          <p>
            identificador <code>{short(object.id)}</code>
          </p>
          {object.canonicalUrl ? (
            <p>
              <a href={object.canonicalUrl} target="_blank" rel="noreferrer">
                Abrir en la herramienta de origen
              </a>
            </p>
          ) : null}
        </section>

        <section className="card">
          <p className="muted">Autoridad y versión</p>
          <p className="metric">{object.authority}</p>
          <p>
            versión en el origen <code>{short(object.sourceRevision)}</code>
          </p>
          <p>visto el {object.observedAt}</p>
          <p>actualizado el {object.updatedAt}</p>
        </section>

        <section className="card">
          <p className="muted">Verificación del origen</p>
          <p className="metric">{verification.status}</p>
          <p>{verification.label}</p>
          {verification.providerHealth ? (
            <p>
              estado de la integración{" "}
              <strong>{verification.providerHealth}</strong>
            </p>
          ) : null}
          {verification.lifecycle ? (
            <p>
              ciclo de vida en el origen{" "}
              <strong>{verification.lifecycle}</strong>
            </p>
          ) : null}
        </section>

        <section className="card">
          <p className="muted">Estado de la sesión</p>
          <p className="metric">{state.session.workStatus}</p>
          <p>
            versión del conocimiento{" "}
            <code>{short(state.session.contextRevisionSetHash)}</code>
          </p>
          <p>{state.contextRevision.status}</p>
        </section>
      </div>

      {isService ? (
        <>
          <h2>Resumen del servicio</h2>
          <div className="grid">
            <section className="card">
              <h3>Responsables</h3>
              {object.owners.length ? (
                <ul>
                  {object.owners.map((owner) => (
                    <li key={owner}>{owner}</li>
                  ))}
                </ul>
              ) : (
                <p className="muted">El origen no indica responsables.</p>
              )}
            </section>

            <section className="card">
              <h3>Actualidad</h3>
              <p>
                visto el {object.observedAt}
                <br />
                actualizado el {object.updatedAt}
                <br />
                versión en el origen <code>{short(object.sourceRevision)}</code>
                <br />
                conocimiento {state.contextRevision.status}
              </p>
            </section>

            <section className="card">
              <h3>Trabajo en curso</h3>
              {activeClaims.length ? (
                <ul>
                  {activeClaims.map((claim) => (
                    <li key={claim.id}>
                      <code>{claim.workKey}</code> · reservado por{" "}
                      <code>{short(claim.ownerPrincipalId)}</code>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">
                  Nadie tiene trabajo reservado sobre este servicio.
                </p>
              )}
            </section>
          </div>

          <div className="grid">
            <section className="card">
              <h3>Dependencias</h3>
              {serviceDependencies.length ? (
                <ul>
                  {serviceDependencies.map(({ event, related }) => (
                    <li key={event.id}>
                      <Link href={`/work/${related.id}?sessionId=${sessionId}`}>
                        {title(related, related.id)}
                      </Link>{" "}
                      <span className="badge">{event.derivation}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">
                  No hay dependencias registradas de forma explícita.
                </p>
              )}
              <h4>Declarada, en el código y observada</h4>
              {dependencyComparison.length ? (
                <ul>
                  {dependencyComparison.map((row) => {
                    const related = byId.get(row.relatedId);
                    return (
                      <li key={row.relatedId}>
                        {title(related, row.relatedId)} ·{" "}
                        <span className="badge">
                          declarada {row.declared ? "sí" : "no"}
                        </span>{" "}
                        <span className="badge">
                          en el código {row.static ? "sí" : "no"}
                        </span>{" "}
                        <span className="badge">
                          observada {row.observed ? "sí" : "no"}
                        </span>{" "}
                        <span className="badge">
                          {perspectiveStatusLabel(row.status)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="muted">
                  No hay vistas de dependencias clasificadas.
                </p>
              )}
              <small className="muted">
                «Las vistas no coinciden» significa que lo declarado, el
                análisis del código y lo observado en ejecución no muestran la
                misma dependencia. Puede ser un desacuerdo real o una vista que
                todavía no la ha observado.
              </small>
            </section>

            <section className="card">
              <h3>Repositorios de código</h3>
              {serviceRepositories.length ? (
                <ul>
                  {serviceRepositories.map(({ event, related }) => (
                    <li key={event.id}>
                      <Link href={`/work/${related.id}?sessionId=${sessionId}`}>
                        {title(related, related.id)}
                      </Link>{" "}
                      <span className="badge">{event.derivation}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">
                  No hay repositorios vinculados de forma explícita.
                </p>
              )}
            </section>

            <section className="card">
              <h3>Incidentes</h3>
              {serviceIncidents.length ? (
                <ul>
                  {serviceIncidents.map(({ event, related }) => (
                    <li key={event.id}>
                      <Link href={`/work/${related.id}?sessionId=${sessionId}`}>
                        {title(related, related.id)}
                      </Link>{" "}
                      <span className="badge">{event.derivation}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">
                  No hay incidentes vinculados de forma explícita.
                </p>
              )}
            </section>
          </div>

          <div className="grid">
            <section className="card">
              <h3>Observado en ejecución</h3>
              {runtimeObservations.length ? (
                <ul>
                  {runtimeObservations.map((event) => (
                    <li key={event.id}>
                      <span className="badge">{event.action}</span>{" "}
                      <span className="badge">{event.derivation}</span> ·{" "}
                      {event.occurredAt} · {event.sourceSystem}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">
                  No hay despliegues, reversiones, actualizaciones ni escalados
                  observados.
                </p>
              )}
            </section>

            <section className="card">
              <h3>Decisiones y reglas</h3>
              {decisionsResponse.decisions.length || serviceRules.length ? (
                <ul>
                  {decisionsResponse.decisions.map((decision) => (
                    <li key={decision.id}>
                      <Link
                        href={`/decisions/${decision.id}?sessionId=${sessionId}`}
                      >
                        {decision.title}
                      </Link>{" "}
                      <span className="badge">{decision.status}</span>
                    </li>
                  ))}
                  {serviceRules.map(({ event, related }) => (
                    <li key={event.id}>
                      <Link href={`/work/${related.id}?sessionId=${sessionId}`}>
                        {title(related, related.id)}
                      </Link>{" "}
                      <span className="badge">RULE</span>{" "}
                      <span className="badge">{event.derivation}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">
                  No hay decisiones revisadas ni reglas vinculadas de forma
                  explícita.
                </p>
              )}
            </section>
          </div>
        </>
      ) : null}

      <h2>Datos del origen</h2>
      <section className="card">
        {Object.keys(object.metadata).length ? (
          <table>
            <thead>
              <tr>
                <th>Campo</th>
                <th>Valor</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(object.metadata)
                .sort(([left], [right]) => left.localeCompare(right))
                .map(([key, value]) => (
                  <tr key={key}>
                    <td>{key}</td>
                    <td>
                      <code>{display(value)}</code>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">El origen no aporta datos adicionales.</p>
        )}
      </section>

      <h2>Relaciones registradas</h2>
      <section className="card">
        <p className="muted">
          Sólo aparecen relaciones registradas explícitamente. Una correlación
          observada o deducida por un modelo conserva su procedencia y no se
          presenta como causa probada.
        </p>
        {relational.length ? (
          <table>
            <thead>
              <tr>
                <th>Sentido</th>
                <th>Acción</th>
                <th>Tipo</th>
                <th>Elemento relacionado</th>
                <th>Procedencia</th>
                <th>Cuándo</th>
              </tr>
            </thead>
            <tbody>
              {relational.map((event) => {
                const relatedId = relatedObjectId(event, object.id);
                const related = relatedId ? byId.get(relatedId) : undefined;
                return (
                  <tr key={event.id}>
                    <td>
                      {relationDirectionLabel(
                        relationDirection(event, object.id),
                      )}
                    </td>
                    <td>{event.action}</td>
                    <td>{event.relationKind ?? "—"}</td>
                    <td>
                      {relatedId && related ? (
                        <Link
                          href={`/work/${relatedId}?sessionId=${sessionId}`}
                        >
                          {title(related, relatedId)}
                        </Link>
                      ) : (
                        <code>{short(relatedId)}</code>
                      )}
                    </td>
                    <td>
                      <span className="badge">{event.derivation}</span>
                    </td>
                    <td>{event.occurredAt}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <p className="muted">No hay relaciones registradas.</p>
        )}
      </section>

      <h2>Código y PR vinculados</h2>
      <section className="card">
        {linkedCode.length ? (
          <table>
            <thead>
              <tr>
                <th>Elemento</th>
                <th>Tipo</th>
                <th>Relación</th>
                <th>Procedencia</th>
              </tr>
            </thead>
            <tbody>
              {linkedCode.map(({ event, related }) => (
                <tr key={event.id}>
                  <td>
                    <Link href={`/work/${related.id}?sessionId=${sessionId}`}>
                      {title(related, related.id)}
                    </Link>
                  </td>
                  <td>{related.workObjectClass}</td>
                  <td>{event.action}</td>
                  <td>
                    <span className="badge">{event.derivation}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">
            No hay código, PR, revisión de código, build ni despliegue vinculado
            de forma explícita.
          </p>
        )}
      </section>

      <h2>Decisiones</h2>
      <section className="card">
        {decisionsResponse.decisions.length ? (
          <table>
            <thead>
              <tr>
                <th>Decisión</th>
                <th>Estado</th>
                <th>Revisión o publicación</th>
              </tr>
            </thead>
            <tbody>
              {decisionsResponse.decisions.map((decision) => (
                <tr key={decision.id}>
                  <td>
                    <Link
                      href={`/decisions/${decision.id}?sessionId=${sessionId}`}
                    >
                      {decision.title}
                    </Link>
                  </td>
                  <td>{decision.status}</td>
                  <td>
                    {decision.reviewId ? (
                      <Link href={`/reviews/${decision.reviewId}`}>
                        {decision.reviewStatus ?? "revisión"}
                      </Link>
                    ) : decision.publishedRevision ? (
                      <code>{short(decision.publishedRevision)}</code>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No hay decisiones vinculadas a este elemento.</p>
        )}
      </section>

      <h2>Hallazgos</h2>
      <section className="card">
        {findings.length ? (
          <ul>
            {findings.map((finding) => (
              <li key={String(finding.id)}>
                <strong>
                  {display(finding.payload.title) !== "—"
                    ? display(finding.payload.title)
                    : display(finding.payload.summary)}
                </strong>
                <br />
                <small className="muted">
                  evento {finding.id} · por {short(finding.actor_principal_id)}{" "}
                  · {finding.created_at}
                </small>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">
            Nadie ha registrado hallazgos mientras trabajaba en este elemento.
          </p>
        )}
      </section>

      <h2>Resultado</h2>
      <section className="card">
        {terminalActivity.length ? (
          <ul>
            {terminalActivity.map((event) => (
              <li key={event.id}>
                <span className="badge">{event.action}</span>{" "}
                <span className="badge">{event.derivation}</span> ·{" "}
                {event.occurredAt}
                {Object.keys(event.payload).length ? (
                  <pre>{JSON.stringify(event.payload, null, 2)}</pre>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">Todavía no consta como resuelto ni cerrado.</p>
        )}
      </section>

      <h2>Trabajo reclamado</h2>
      <section className="card">
        {objectClaims.length ? (
          <table>
            <thead>
              <tr>
                <th>Reservado por</th>
                <th>Estado</th>
                <th>Trabajo</th>
                <th>Turno</th>
                <th>Reservado hasta</th>
              </tr>
            </thead>
            <tbody>
              {objectClaims.map((claim) => (
                <tr key={claim.id}>
                  <td>
                    <code>{short(claim.ownerPrincipalId)}</code>
                  </td>
                  <td>{claim.status}</td>
                  <td>
                    <code>{claim.workKey}</code>
                  </td>
                  <td>{claim.fencingToken}</td>
                  <td>{claim.leaseExpiresAt}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">
            Ningún agente ni persona ha reclamado trabajo sobre este elemento.
          </p>
        )}
      </section>

      <h2>Contexto usado por el agente</h2>
      <section className="card">
        {contextPackets.length ? (
          <>
            <p>
              El agente consultó {contextPackets.length}{" "}
              {contextPackets.length === 1
                ? "paquete de contexto"
                : "paquetes de contexto"}{" "}
              sobre este elemento.
            </p>
            <details>
              <summary>Ver identificadores técnicos del contexto</summary>
              <table>
                <thead>
                  <tr>
                    <th>Paquete</th>
                    <th>Huella</th>
                    <th>Versión del corpus</th>
                    <th>Fecha</th>
                  </tr>
                </thead>
                <tbody>
                  {contextPackets.map((packet) => (
                    <tr key={packet.id}>
                      <td>
                        <code>{short(packet.id)}</code>
                      </td>
                      <td>
                        <code>{short(packet.packetHash)}</code>
                      </td>
                      <td>
                        <code>{short(packet.corpusRevision)}</code>
                      </td>
                      <td>{packet.createdAt}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </>
        ) : (
          <p className="muted">
            Ningún agente ha consultado contexto sobre este elemento.
          </p>
        )}
      </section>

      <h2>Historial de actividad</h2>
      <section className="card">
        {activityResponse.events.length ? (
          <table>
            <thead>
              <tr>
                <th>Cuándo</th>
                <th>Acción</th>
                <th>Quién</th>
                <th>Origen</th>
                <th>Procedencia</th>
                <th>Evidencia</th>
              </tr>
            </thead>
            <tbody>
              {activityResponse.events.map((event) => (
                <tr key={event.id}>
                  <td>{event.occurredAt}</td>
                  <td>{event.action}</td>
                  <td>
                    <code>
                      {short(event.actorPrincipalId ?? event.actorExternalId)}
                    </code>
                  </td>
                  <td>{event.sourceSystem}</td>
                  <td>
                    <span className="badge">{event.derivation}</span>
                  </td>
                  <td>
                    {event.evidenceRefs.length
                      ? event.evidenceRefs.join(" · ")
                      : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No hay actividad registrada.</p>
        )}
      </section>

      <h2>Detalle de cada actividad</h2>
      <div className="grid">
        {activityResponse.events
          .filter((event) => Object.keys(event.payload).length > 0)
          .map((event) => (
            <section className="card" key={event.id}>
              <h3>
                {event.action} · {event.occurredAt}
              </h3>
              <pre>{JSON.stringify(event.payload, null, 2)}</pre>
            </section>
          ))}
      </div>
    </main>
  );
}
