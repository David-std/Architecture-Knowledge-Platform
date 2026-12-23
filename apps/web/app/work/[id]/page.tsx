import { t } from "../../../lib/i18n";
import { RawData } from "../../components/raw-data";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader, Status } from "../../components/ui";
import { akp, akpPage } from "../../../lib/api";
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
import { Record, Records } from "../records";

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

/** The rest of the activity opens on request. */
const ACTIVITY_AT_FIRST = 12;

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
      akpPage<{ refs: ExternalRef[] }>(
        `/v1/sessions/${encodeURIComponent(sessionId)}/external-refs`,
      ),
      akpPage<{ events: Activity[] }>(
        `/v1/sessions/${encodeURIComponent(sessionId)}/activity?objectRefId=${encodeURIComponent(id)}&limit=200`,
      ),
      akpPage<SessionState>(
        `/v1/sessions/${encodeURIComponent(sessionId)}/state`,
      ),
      akpPage<{ decisions: Decision[] }>(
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
      : (event.actorExternalId ?? t("Alguien sin identificar"));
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
      other
        ? title(other, other.id)
        : t("un elemento que no está en esta sesión"),
    );
  };

  const objectLink = (related: ExternalRef) => (
    <Link href={`/work/${related.id}?sessionId=${sessionId}`}>
      {title(related, related.id)}
    </Link>
  );
  const activityItem = (event: Activity) => (
    <li key={event.id}>
      <time dateTime={event.occurredAt}>
        {dateTimeLabel(event.occurredAt).replace(/ UTC$/u, "")}
      </time>
      <span className="activity-who">{actorName(event)}</span>
      <span>
        {relationText(event) ?? activityLabel(event.action)}
        <span className="cell-note">
          {derivationLabel(event.derivation)}
          {t(", en")} {providersLabel([event.sourceSystem])}
        </span>
      </span>
    </li>
  );
  const yesNo = (value: boolean) => (value ? t("Sí") : t("No"));

  return (
    <main>
      <PageHeader
        title={title(object, object.id)}
        description={t`${kind} de ${provider}, vinculado a una sesión de trabajo.`}
        state={
          <>
            {finished ? (
              <Status tone="ok">{activityLabel(finished.action)}</Status>
            ) : (
              <Status tone="quiet">{t("No consta como terminado")}</Status>
            )}
            <span>
              {object.owners.length
                ? t`Responsables: ${sentenceList(object.owners)}`
                : t("El origen no indica responsables")}
            </span>
            <span>
              {t("Sesión:")}{" "}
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
              {t("Abrir en ")}
              {provider}
            </a>
          ) : null
        }
      />

      <div className="home">
        <div>
          <section aria-labelledby="work-claims">
            <h2 id="work-claims">{t("Quién lo tiene")}</h2>
            {objectClaims.length ? (
              <ul className="findings">
                {objectClaims.map((claim) => {
                  const current = activeClaims.includes(claim);
                  const over = claim.status === "ACTIVE" && !current;
                  const owner = principalName(claim.ownerPrincipalId);
                  const until = dateTimeLabel(claim.leaseExpiresAt);
                  return (
                    <li className="has-action" key={claim.id}>
                      <strong>
                        {current
                          ? t`Lo tiene ${owner} hasta el ${until}`
                          : over
                            ? t`Lo tenía ${owner} hasta el ${until}`
                            : t`Lo tuvo ${owner}`}
                      </strong>
                      <span>{claim.workKey}</span>
                      <Status
                        tone={current ? "ok" : over ? "attention" : "quiet"}
                      >
                        {current
                          ? t("Reserva vigente")
                          : over
                            ? t("Reserva vencida")
                            : codeLabel(claim.status)}
                      </Status>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="session-empty">
                {t(
                  "Nadie ha reservado trabajo sobre este elemento en la sesión.",
                )}
              </p>
            )}
          </section>

          {findings.length || terminalActivity.length ? (
            <section className="session-part" aria-labelledby="work-findings">
              <h2 id="work-findings">{t("Resultado y hallazgos")}</h2>
              <ul className="findings">
                {terminalActivity.map((event) => (
                  <li key={event.id}>
                    <strong>
                      {relationText(event) ?? activityLabel(event.action)}
                    </strong>
                    <span>
                      {derivationLabel(event.derivation)}
                      {t(". Lo registró")} {actorName(event)}
                      {t(" el ")}
                      {dateTimeLabel(event.occurredAt)}
                    </span>
                  </li>
                ))}
                {findings.map((finding) => (
                  <li key={`finding-${finding.id}`}>
                    <strong>
                      {display(finding.payload.title) !== "—"
                        ? display(finding.payload.title)
                        : display(finding.payload.summary)}
                    </strong>
                    <span>
                      {t("Hallazgo nº ")}
                      {finding.id}
                      {t(" de")} {principalName(finding.actor_principal_id)},{" "}
                      {dateTimeLabel(finding.created_at)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {decisionsResponse.decisions.length ? (
            <section className="session-part" aria-labelledby="work-decisions">
              <h2 id="work-decisions">{t("Decisiones")}</h2>
              <ul className="findings">
                {decisionsResponse.decisions.map((decision) => {
                  const about = decisionState(decision.status);
                  return (
                    <li className="has-action" key={decision.id}>
                      <strong>
                        <Link
                          href={`/decisions/${decision.id}?sessionId=${sessionId}`}
                        >
                          {decision.title}
                        </Link>
                      </strong>
                      <span>
                        {about.meaning}{" "}
                        {decision.reviewId ? (
                          <Link href={`/reviews/${decision.reviewId}`}>
                            {decision.reviewStatus
                              ? t`Revisión ${reviewState(decision.reviewStatus).label.toLowerCase()}`
                              : t("Ver su revisión")}
                          </Link>
                        ) : null}
                      </span>
                      <Status tone={about.tone}>{about.label}</Status>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          {dependencyComparison.length ? (
            <section
              className="session-part"
              aria-labelledby="service-dependencies"
            >
              <h2 id="service-dependencies">{t("Dependencias")}</h2>
              <table className="stack-table">
                <thead>
                  <tr>
                    <th>{t("Dependencia")}</th>
                    <th>{t("Declarada")}</th>
                    <th>{t("En el código")}</th>
                    <th>{t("Observada")}</th>
                    <th>{t("Resultado")}</th>
                  </tr>
                </thead>
                <tbody>
                  {dependencyComparison.map((row) => {
                    const other = byId.get(row.relatedId);
                    return (
                      <tr key={row.relatedId}>
                        <td data-label={t("Dependencia")}>
                          {other ? objectLink(other) : row.relatedId}
                        </td>
                        <td data-label={t("Declarada")}>
                          {yesNo(row.declared)}
                        </td>
                        <td data-label={t("En el código")}>
                          {yesNo(row.static)}
                        </td>
                        <td data-label={t("Observada")}>
                          {yesNo(row.observed)}
                        </td>
                        <td data-label={t("Resultado")}>
                          <Status
                            tone={row.status === "ALIGNED" ? "ok" : "attention"}
                          >
                            {perspectiveStatusLabel(row.status)}
                          </Status>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="session-empty">
                {t(
                  "Que las vistas no coincidan puede ser un desacuerdo real o una vista que aún no la ha observado.",
                )}
              </p>
            </section>
          ) : null}

          <section className="session-part" aria-labelledby="work-relations">
            <h2 id="work-relations">{t("Relaciones registradas")}</h2>
            {relational.length ? (
              <>
                <table className="stack-table">
                  <thead>
                    <tr>
                      <th>{t("Relación")}</th>
                      <th>{t("Tipo")}</th>
                      <th>{t("Cómo se sabe")}</th>
                      <th className="is-end">{t("Fecha")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {relational.map((event) => {
                      const relatedId = relatedObjectId(event, object.id);
                      const other = relatedId ? byId.get(relatedId) : undefined;
                      return (
                        <tr key={event.id}>
                          <td data-label={t("Relación")}>
                            {other
                              ? objectLink(other)
                              : t("Un elemento que no está en esta sesión")}
                            <span className="cell-note">
                              {relationText(event) ??
                                `${relationDirectionLabel(relationDirection(event, object.id))}: ${
                                  event.relationKind
                                    ? relationLabel(
                                        event.relationKind,
                                      ).toLowerCase()
                                    : activityLabel(event.action).toLowerCase()
                                }.`}
                            </span>
                          </td>
                          <td data-label={t("Tipo")}>
                            {objectClassLabel(other?.workObjectClass)}
                          </td>
                          <td data-label={t("Cómo se sabe")}>
                            {derivationLabel(event.derivation)}
                          </td>
                          <td className="is-end" data-label={t("Fecha")}>
                            {dateTimeLabel(event.occurredAt)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <p className="session-empty">
                  {t(
                    "Solo las registradas de forma explícita. Que dos cosas coincidan no prueba que una cause la otra.",
                  )}
                </p>
              </>
            ) : (
              <p className="session-empty">
                {t(
                  "No hay código, incidentes ni otros elementos vinculados de forma explícita.",
                )}
              </p>
            )}
          </section>

          {newestFirst.length ? (
            <section className="session-part" aria-labelledby="work-activity">
              <h2 id="work-activity">{t("Actividad")}</h2>
              <ol className="activity">
                {newestFirst.slice(0, ACTIVITY_AT_FIRST).map(activityItem)}
              </ol>
              {newestFirst.length > ACTIVITY_AT_FIRST ? (
                <details className="tech">
                  <summary>
                    {t("Actividad anterior (")}
                    {newestFirst.length - ACTIVITY_AT_FIRST})
                  </summary>
                  <ol className="activity">
                    {newestFirst.slice(ACTIVITY_AT_FIRST).map(activityItem)}
                  </ol>
                </details>
              ) : null}
              <p className="session-empty">{t("Horas en UTC.")}</p>
            </section>
          ) : null}
        </div>

        <aside className="home-side" aria-label={t("Estado")}>
          <section aria-labelledby="work-state">
            <h2 id="work-state">{t("Estado")}</h2>
            <dl className="side-facts">
              <dt>{t("Verificación")}</dt>
              <dd>
                <Status
                  tone={
                    verification.status === "PROVIDER_VERIFIED"
                      ? "ok"
                      : "attention"
                  }
                >
                  {verification.status === "PROVIDER_VERIFIED"
                    ? t("Verificado")
                    : t("Sin verificar")}
                </Status>
                <span className="cell-note">{verification.label}.</span>
              </dd>
              {verification.providerHealth ? (
                <>
                  <dt>{t("Integración")}</dt>
                  <dd>{providerHealthLabel(verification.providerHealth)}</dd>
                </>
              ) : null}
              <dt>{t("Autoridad")}</dt>
              <dd>{sourceAuthorityLabel(object.authority)}</dd>
              <dt>{t("Sesión")}</dt>
              <dd>{session.label}</dd>
              <dt>{t("Conocimiento usado")}</dt>
              <dd>
                <Status tone={context.tone}>{context.label}</Status>
              </dd>
              <dt>{t("Contexto usado por el agente")}</dt>
              <dd>
                {contextPackets.length
                  ? quantity(
                      contextPackets.length,
                      t("paquete de contexto"),
                      t("paquetes de contexto"),
                    )
                  : t("Ninguno sobre este elemento")}
              </dd>
              <dt>{t("Visto en el origen")}</dt>
              <dd>{dateTimeLabel(object.observedAt)}</dd>
              <dt>{t("Actualizado")}</dt>
              <dd>{dateTimeLabel(object.updatedAt)}</dd>
            </dl>
          </section>
          {decisionsResponse.decisions.length ? null : (
            <section aria-labelledby="no-decisions">
              <h2 id="no-decisions">{t("Decisiones")}</h2>
              <p className="side-note">
                {t("No hay ninguna vinculada a este elemento.")}
              </p>
            </section>
          )}
        </aside>
      </div>

      <Records>
        <Record
          title={t("Identificadores y versiones")}
          items={[
            [t("Identificador en el origen"), object.externalId],
            [t("Elemento"), object.id],
            [t("Tipo en el origen"), object.objectType],
            [t("Clase"), object.workObjectClass ?? "REFERENCE"],
            [t("Versión en el origen"), object.sourceRevision],
            [t("Estado en el origen"), verification.lifecycle],
            [t("Verificación"), verification.status],
            [
              t("Versión del conocimiento"),
              state.session.contextRevisionSetHash,
            ],
          ]}
        />
        <Record
          title={t`Datos que aporta ${provider}`}
          items={Object.entries(object.metadata)
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([key, value]) => [key, display(value)])}
        />
        <Record
          title={t("Reservas")}
          items={objectClaims.map((claim) => [
            t`${claim.workKey}, turno ${claim.fencingToken}, hasta ${claim.leaseExpiresAt}`,
            claim.ownerPrincipalId,
          ])}
        />
        <Record
          title={t("Relaciones")}
          items={relational.map((event) => [
            `${event.action}${event.relationKind ? `, ${event.relationKind}` : ""}`,
            relatedObjectId(event, object.id),
          ])}
        />
        <Record
          title={t("Decisiones publicadas")}
          items={decisionsResponse.decisions.map((decision) => [
            decision.title,
            decision.publishedRevision,
          ])}
        />
        <Record
          title={t("Paquetes de contexto")}
          items={contextPackets.map((packet) => [
            dateTimeLabel(packet.createdAt),
            t`${packet.id}, huella ${packet.packetHash}, versión del contenido ${packet.corpusRevision}`,
          ])}
        />
        {newestFirst.some(
          (event) =>
            event.evidenceRefs.length || Object.keys(event.payload).length,
        ) ? (
          <RawData
            name={t("Datos de cada actividad")}
            file="actividad.json"
            value={JSON.stringify(
              newestFirst
                .filter(
                  (event) =>
                    event.evidenceRefs.length ||
                    Object.keys(event.payload).length,
                )
                .map(({ id, action, occurredAt, evidenceRefs, payload }) => ({
                  id,
                  action,
                  occurredAt,
                  evidenceRefs,
                  payload,
                })),
              null,
              2,
            )}
          />
        ) : null}
      </Records>
    </main>
  );
}
