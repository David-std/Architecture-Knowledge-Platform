import Link from "next/link";
import { notFound } from "next/navigation";
import {
  Empty,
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
  activityLabel,
  contextState,
  decisionState,
  derivationLabel,
  objectClassLabel,
  providerHealthLabel,
  quantity,
  relationLabel,
  reviewState,
  sentenceList,
  sessionState,
  sourceAuthorityLabel,
} from "../../../lib/work-labels";
import {
  compareDependencyPerspectives,
  endingEvent,
  externalRefVerification,
  perspectiveStatusLabel,
  relatedObjectId,
  relationDirection,
  relationDirectionLabel,
  relationSentence,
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
  principals?: Array<{ id: string; display_name?: string | null }>;
  claims: Claim[];
  contextPackets: ContextPacketSummary[];
  events: SessionEvent[];
  contextRevision: {
    status: string;
  };
};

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

  const principalName = principalNamer(state.principals ?? []);
  const actorName = (event: Activity) =>
    event.actorPrincipalId
      ? principalName(event.actorPrincipalId)
      : (event.actorExternalId ?? "Alguien sin identificar");
  const kind = objectClassLabel(object.workObjectClass);
  const session = sessionState(state.session.workStatus);
  const context = contextState(state.contextRevision.status);
  const newestFirst = [...activityResponse.events].sort((left, right) =>
    right.occurredAt.localeCompare(left.occurredAt),
  );
  const finished = endingEvent(activityResponse.events, object.id);
  const provider = providersLabel([object.provider]);
  const relationText = (event: Activity) => {
    const otherId = relatedObjectId(event, object.id);
    const other = otherId ? byId.get(otherId) : undefined;
    return relationSentence(
      event,
      object.id,
      other ? title(other, other.id) : "un elemento que no está en esta sesión",
    );
  };

  const objectLink = (related: ExternalRef) => (
    <Link href={`/work/${related.id}?sessionId=${sessionId}`}>
      {title(related, related.id)}
    </Link>
  );
  const related = (items: typeof relatedObjects, empty: string) =>
    items.length ? (
      <Rows>
        {items.map(({ event, related: item }) => (
          <Row
            key={event.id}
            title={objectLink(item)}
            meta={[
              objectClassLabel(item.workObjectClass),
              derivationLabel(event.derivation),
            ]}
          />
        ))}
      </Rows>
    ) : (
      <Empty>{empty}</Empty>
    );
  const yesNo = (value: boolean) => (value ? "Sí" : "No");

  return (
    <main>
      <PageHeader
        title={title(object, object.id)}
        description={`${kind} de ${provider}, vinculado a una sesión de trabajo.`}
        state={
          <>
            {finished ? (
              <Status tone="ok">{activityLabel(finished.action)}</Status>
            ) : (
              <Status tone="quiet">No consta como terminado</Status>
            )}
            <span>
              {object.owners.length
                ? `Responsables: ${sentenceList(object.owners)}`
                : "El origen no indica responsables"}
            </span>
            <span>
              Sesión:{" "}
              <Link href={`/sessions/${sessionId}`}>
                {state.session.purpose}
              </Link>
            </span>
          </>
        }
        actions={
          object.canonicalUrl ? (
            <a
              className="button"
              href={object.canonicalUrl}
              target="_blank"
              rel="noreferrer"
            >
              Abrir en {provider}
            </a>
          ) : null
        }
      />

      <div className="columns">
        <div>
          <Section
            id="work-claims"
            title="Quién lo tiene"
            description="Reservas de trabajo sobre este elemento en la sesión."
          >
            {objectClaims.length ? (
              <Rows>
                {objectClaims.map((claim) => {
                  const current = activeClaims.includes(claim);
                  const over = claim.status === "ACTIVE" && !current;
                  const until = dateTimeLabel(claim.leaseExpiresAt);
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
                          ? `Lo tiene ${principalName(claim.ownerPrincipalId)} hasta el ${until}.`
                          : over
                            ? `Lo tenía ${principalName(claim.ownerPrincipalId)} hasta el ${until}.`
                            : `Lo tuvo ${principalName(claim.ownerPrincipalId)}.`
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
            ) : (
              <Empty>Nadie ha reservado trabajo sobre este elemento.</Empty>
            )}
          </Section>

          {findings.length || terminalActivity.length ? (
            <Section id="work-findings" title="Resultado y hallazgos">
              <Rows>
                {terminalActivity.map((event) => (
                  <Row
                    key={event.id}
                    title={relationText(event) ?? activityLabel(event.action)}
                    summary={derivationLabel(event.derivation)}
                    meta={[actorName(event), dateTimeLabel(event.occurredAt)]}
                    detail={
                      Object.keys(event.payload).length ? (
                        <TechDetails>
                          <pre>{JSON.stringify(event.payload, null, 2)}</pre>
                        </TechDetails>
                      ) : null
                    }
                  />
                ))}
                {findings.map((finding) => (
                  <Row
                    key={`finding-${finding.id}`}
                    title={
                      display(finding.payload.title) !== "—"
                        ? display(finding.payload.title)
                        : display(finding.payload.summary)
                    }
                    meta={[
                      `Hallazgo nº ${finding.id}`,
                      principalName(finding.actor_principal_id),
                      dateTimeLabel(finding.created_at),
                    ]}
                  />
                ))}
              </Rows>
            </Section>
          ) : null}

          <Section id="work-decisions" title="Decisiones">
            {decisionsResponse.decisions.length ? (
              <Rows>
                {decisionsResponse.decisions.map((decision) => {
                  const about = decisionState(decision.status);
                  return (
                    <Row
                      key={decision.id}
                      title={
                        <Link
                          href={`/decisions/${decision.id}?sessionId=${sessionId}`}
                        >
                          {decision.title}
                        </Link>
                      }
                      status={<Status tone={about.tone}>{about.label}</Status>}
                      summary={about.meaning}
                      meta={[
                        decision.reviewId ? (
                          <Link href={`/reviews/${decision.reviewId}`}>
                            {decision.reviewStatus
                              ? `Revisión ${reviewState(decision.reviewStatus).label.toLowerCase()}`
                              : "Ver su revisión"}
                          </Link>
                        ) : null,
                      ]}
                      detail={
                        <TechDetails
                          items={[
                            ["Versión publicada", decision.publishedRevision],
                          ]}
                        />
                      }
                    />
                  );
                })}
              </Rows>
            ) : (
              <Empty>No hay decisiones vinculadas a este elemento.</Empty>
            )}
          </Section>

          {isService ? (
            <>
              <Section
                id="service-dependencies"
                title="Dependencias"
                description="Lo declarado, lo que se ve en el código y lo observado en ejecución pueden no coincidir. Puede ser un desacuerdo real o una vista que aún no la ha observado."
              >
                {related(
                  serviceDependencies,
                  "No hay dependencias registradas de forma explícita.",
                )}
                {dependencyComparison.length ? (
                  <table className="stack-table">
                    <thead>
                      <tr>
                        <th>Dependencia</th>
                        <th>Declarada</th>
                        <th>En el código</th>
                        <th>Observada</th>
                        <th>Resultado</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dependencyComparison.map((row) => (
                        <tr key={row.relatedId}>
                          <td data-label="Dependencia">
                            {title(byId.get(row.relatedId), row.relatedId)}
                          </td>
                          <td data-label="Declarada">{yesNo(row.declared)}</td>
                          <td data-label="En el código">{yesNo(row.static)}</td>
                          <td data-label="Observada">{yesNo(row.observed)}</td>
                          <td data-label="Resultado">
                            <Status
                              tone={
                                row.status === "ALIGNED" ? "ok" : "attention"
                              }
                            >
                              {perspectiveStatusLabel(row.status)}
                            </Status>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : null}
              </Section>
              <Section id="service-incidents" title="Incidentes">
                {related(
                  serviceIncidents,
                  "No hay incidentes vinculados de forma explícita.",
                )}
              </Section>
              <Section id="service-runtime" title="Observado en ejecución">
                {runtimeObservations.length ? (
                  <Rows>
                    {runtimeObservations.map((event) => (
                      <Row
                        key={event.id}
                        title={activityLabel(event.action)}
                        summary={derivationLabel(event.derivation)}
                        meta={[
                          dateTimeLabel(event.occurredAt),
                          providersLabel([event.sourceSystem]),
                        ]}
                      />
                    ))}
                  </Rows>
                ) : (
                  <Empty>
                    No constan despliegues, reversiones, actualizaciones ni
                    escalados.
                  </Empty>
                )}
              </Section>
              {serviceRules.length ? (
                <Section id="service-rules" title="Reglas">
                  {related(serviceRules, "")}
                </Section>
              ) : null}
              <Section id="service-repositories" title="Repositorios de código">
                {related(
                  serviceRepositories,
                  "No hay repositorios vinculados de forma explícita.",
                )}
              </Section>
            </>
          ) : null}

          <Section id="work-code" title="Código vinculado">
            {related(
              linkedCode,
              "No hay cambios de código, revisiones, compilaciones ni despliegues vinculados de forma explícita.",
            )}
          </Section>

          <Section
            id="work-relations"
            title="Relaciones registradas"
            description="Solo las que alguien o algo registró de forma explícita. Que dos cosas coincidan no prueba que una cause la otra."
          >
            {relational.length ? (
              <Rows>
                {relational.map((event) => {
                  const relatedId = relatedObjectId(event, object.id);
                  const other = relatedId ? byId.get(relatedId) : undefined;
                  return (
                    <Row
                      key={event.id}
                      title={
                        other
                          ? objectLink(other)
                          : "Un elemento que no está en esta sesión"
                      }
                      summary={
                        relationText(event) ??
                        `${relationDirectionLabel(relationDirection(event, object.id))}: ${
                          event.relationKind
                            ? relationLabel(event.relationKind).toLowerCase()
                            : activityLabel(event.action).toLowerCase()
                        }.`
                      }
                      meta={[
                        derivationLabel(event.derivation),
                        dateTimeLabel(event.occurredAt),
                      ]}
                      detail={
                        <TechDetails
                          items={[
                            ["Elemento", relatedId],
                            ["Acción", event.action],
                            ["Tipo de relación", event.relationKind],
                          ]}
                        />
                      }
                    />
                  );
                })}
              </Rows>
            ) : (
              <Empty>No hay relaciones registradas.</Empty>
            )}
          </Section>
        </div>

        <div>
          <Section id="work-state" title="Estado">
            <dl className="facts">
              <dt>Responsables</dt>
              <dd>
                {object.owners.length
                  ? sentenceList(object.owners)
                  : "El origen no los indica"}
              </dd>
              <dt>Sesión</dt>
              <dd>{session.label}</dd>
              <dt>Conocimiento</dt>
              <dd>
                <Status tone={context.tone}>{context.label}</Status>
              </dd>
              <dt>Verificación</dt>
              <dd>
                <Status
                  tone={
                    verification.status === "PROVIDER_VERIFIED"
                      ? "ok"
                      : "attention"
                  }
                >
                  {verification.status === "PROVIDER_VERIFIED"
                    ? "Verificado"
                    : "Sin verificar"}
                </Status>
                <br />
                {verification.label}.
              </dd>
              {verification.providerHealth ? (
                <>
                  <dt>Integración</dt>
                  <dd>{providerHealthLabel(verification.providerHealth)}</dd>
                </>
              ) : null}
              <dt>Autoridad</dt>
              <dd>{sourceAuthorityLabel(object.authority)}</dd>
              <dt>Visto</dt>
              <dd>{dateTimeLabel(object.observedAt)}</dd>
              <dt>Actualizado</dt>
              <dd>{dateTimeLabel(object.updatedAt)}</dd>
            </dl>
            <TechDetails
              summary="Identificadores y versiones"
              items={[
                ["Identificador en el origen", object.externalId],
                ["Elemento", object.id],
                ["Tipo en el origen", object.objectType],
                ["Clase", object.workObjectClass ?? "REFERENCE"],
                ["Versión en el origen", object.sourceRevision],
                ["Estado en el origen", verification.lifecycle],
                ["Verificación", verification.status],
                [
                  "Versión del conocimiento",
                  state.session.contextRevisionSetHash,
                ],
              ]}
            />
          </Section>

          <Section id="work-context" title="Contexto usado por el agente">
            <p className="section-body">
              {contextPackets.length
                ? `Los agentes consultaron ${quantity(contextPackets.length, "paquete de contexto", "paquetes de contexto")} sobre este elemento.`
                : "Ningún agente ha consultado contexto sobre este elemento."}
            </p>
            {contextPackets.length ? (
              <details className="tech">
                <summary>Ver identificadores técnicos del contexto</summary>
                {contextPackets.map((packet, index) => (
                  <TechDetails
                    key={packet.id}
                    summary={`Paquete ${index + 1}, ${dateTimeLabel(packet.createdAt)}`}
                    items={[
                      ["Paquete", packet.id],
                      ["Huella", packet.packetHash],
                      ["Versión del contenido", packet.corpusRevision],
                    ]}
                  />
                ))}
              </details>
            ) : null}
          </Section>
        </div>
      </div>

      <Section id="work-trace" title="Datos y registro">
        {Object.keys(object.metadata).length ? (
          <details className="tech">
            <summary>
              Datos que aporta {provider} ({Object.keys(object.metadata).length}
              )
            </summary>
            <dl className="facts">
              {Object.entries(object.metadata)
                .sort(([left], [right]) => left.localeCompare(right))
                .map(([key, value]) => (
                  <div key={key} style={{ display: "contents" }}>
                    <dt>
                      <code>{key}</code>
                    </dt>
                    <dd>
                      <code>{display(value)}</code>
                    </dd>
                  </div>
                ))}
            </dl>
          </details>
        ) : (
          <p className="section-body">El origen no aporta datos adicionales.</p>
        )}
        {newestFirst.length ? (
          <details className="tech">
            <summary>Historial de actividad ({newestFirst.length})</summary>
            <ol className="timeline">
              {newestFirst.map((event) => (
                <li key={event.id}>
                  <span className="timeline-when">
                    {dateTimeLabel(event.occurredAt)}
                  </span>
                  <div>
                    <strong>{activityLabel(event.action)}</strong>
                    <br />
                    {actorName(event)}. {derivationLabel(event.derivation)}.
                    {event.evidenceRefs.length ||
                    Object.keys(event.payload).length ? (
                      <TechDetails
                        items={[
                          ["Evidencia", event.evidenceRefs.join(", ")],
                          ["Acción", event.action],
                        ]}
                      >
                        {Object.keys(event.payload).length ? (
                          <pre>{JSON.stringify(event.payload, null, 2)}</pre>
                        ) : null}
                      </TechDetails>
                    ) : null}
                  </div>
                  <span className="muted">
                    {providersLabel([event.sourceSystem])}
                  </span>
                </li>
              ))}
            </ol>
          </details>
        ) : (
          <p className="muted">No hay actividad registrada.</p>
        )}
      </Section>
    </main>
  );
}
