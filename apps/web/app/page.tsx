import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { akp, akpOptional } from "../lib/api";
import { describeFinding } from "../lib/findings";
import { codeLabel, dateTimeLabel } from "../lib/labels";
import { describeReview } from "../lib/review-title";
import {
  Empty,
  PageHeader,
  Row,
  Rows,
  Section,
  Status,
  TechDetails,
} from "./components/ui";

type ReviewRow = {
  id: string;
  status: string;
  author_name?: string | null;
  impact_manifest: Record<string, unknown>;
  updated_at: string;
};

type WorkObject = {
  id: string;
  provider: string;
  external_id: string;
  title?: string | null;
  authority: string;
  work_object_class: string;
};

type Review = {
  id: string;
  status: string;
  updated_at: string;
};

type Finding = {
  id: string;
  severity: string;
  code: string;
  summary: string;
  last_seen_at: string;
};

type Session = {
  id: string;
  purpose: string;
  active_participants: number;
  updated_at: string;
};

type Freshness = {
  vault_id: string;
  corpus_revision?: string | null;
  lexical_revision?: string | null;
  graph_revision?: string | null;
  context_pack_revision?: string | null;
  status: string;
  updated_at: string;
};

type WorkspaceHome = {
  generatedAt: string;
  projects: Array<{ id: string }>;
  goals: WorkObject[];
  workItems: WorkObject[];
  pullRequests: WorkObject[];
  incidentsAndDeployments: WorkObject[];
  pendingReviews: Review[];
  assuranceFindings: Finding[];
  activeSessions: Session[];
  activeClaims: Array<{ id: string }>;
  recentHandoffs: Array<{
    id: string | number;
    session_id: string;
    payload?: { summary?: unknown };
  }>;
  freshness: Freshness[];
  connectors: Array<{ attention: number }>;
  federation: Array<{
    space_id: string;
    trust_state: string;
    discovery_mode: string;
    count: number;
    last_seen_at: string | null;
    degraded: number;
    circuit_open: number;
    failure_codes: string[];
  }>;
};

const severityRank: Record<string, number> = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
};

function workTitle(item: WorkObject): string {
  return item.title?.trim() || item.external_id;
}

function revisionParity(item: Freshness): boolean {
  return Boolean(
    item.corpus_revision &&
    item.lexical_revision === item.corpus_revision &&
    item.graph_revision === item.corpus_revision &&
    item.context_pack_revision === item.corpus_revision,
  );
}

const count = (total: number, one: string, many: string) =>
  `${total} ${total === 1 ? one : many}`;

export default async function Home() {
  let home: WorkspaceHome | null = null;
  try {
    home = await akpOptional<WorkspaceHome>("/v1/operator/workspace-home");
  } catch (caught) {
    unstable_rethrow(caught);
  }

  if (!home) {
    return (
      <main>
        <PageHeader title="Inicio" />
        <Empty
          action={
            <Link className="button-primary" href="/getting-started">
              Ver primeros pasos
            </Link>
          }
        >
          Tu cuenta todavía no tiene acceso a ninguna base de conocimiento. Pide
          acceso a quien administra el equipo o sigue los primeros pasos.
        </Empty>
      </main>
    );
  }

  const { reviews } = await akp<{ reviews: ReviewRow[] }>("/v1/reviews");
  const pending = reviews.filter((review) => review.status === "PENDING");

  // The same problem on several documents is one thing to look at.
  const findings = [
    ...home.assuranceFindings
      .reduce((groups, finding) => {
        const group = groups.get(finding.code);
        if (group) group.count += 1;
        else groups.set(finding.code, { finding, count: 1 });
        return groups;
      }, new Map<string, { finding: Finding; count: number }>())
      .values(),
  ].sort(
    (left, right) =>
      (severityRank[left.finding.severity] ?? 4) -
      (severityRank[right.finding.severity] ?? 4),
  );
  const urgent = findings.filter(({ finding }) =>
    ["CRITICAL", "HIGH"].includes(finding.severity),
  );

  const unhealthy = home.freshness.filter(
    (item) =>
      !["READY", "CONSISTENT"].includes(item.status.toUpperCase()) ||
      !revisionParity(item),
  );
  const connectorAttention = home.connectors.reduce(
    (sum, item) => sum + Number(item.attention ?? 0),
    0,
  );
  const degraded = home.federation.reduce(
    (sum, item) => sum + Number(item.degraded ?? 0),
    0,
  );
  const paused = home.federation.reduce(
    (sum, item) => sum + Number(item.circuit_open ?? 0),
    0,
  );
  const failureCodes = [
    ...new Set(home.federation.flatMap((item) => item.failure_codes ?? [])),
  ];
  const work = [
    ...home.goals,
    ...home.workItems,
    ...home.pullRequests,
    ...home.incidentsAndDeployments,
  ];
  const attention =
    pending.length +
    urgent.length +
    (connectorAttention > 0 ? 1 : 0) +
    (unhealthy.length > 0 ? 1 : 0);

  return (
    <main>
      <PageHeader
        title="Inicio"
        description={
          attention
            ? `${count(attention, "asunto necesita", "asuntos necesitan")} tu atención.`
            : "No hay nada pendiente. Puedes consultar o proponer conocimiento."
        }
        actions={
          <>
            <Link className="button" href="/author">
              Proponer conocimiento
            </Link>
            <Link className="button-primary" href="/ask">
              Preguntar
            </Link>
          </>
        }
      />

      <div className="columns">
        <div>
          <Section
            id="attention-reviews"
            title="Por revisar"
            description="Nada de esto se publica hasta que una persona lo aprueba."
            action={<Link href="/reviews">Todas las revisiones</Link>}
          >
            {pending.length ? (
              <Rows>
                {pending.slice(0, 6).map((review) => {
                  const about = describeReview(review);
                  return (
                    <Row
                      key={review.id}
                      title={
                        <Link href={`/reviews/${review.id}`}>
                          {about.title}
                        </Link>
                      }
                      summary={about.reason}
                      meta={[
                        about.kind,
                        review.author_name,
                        dateTimeLabel(review.updated_at),
                      ]}
                      action={
                        <Link
                          className="button"
                          href={`/reviews/${review.id}`}
                          aria-label={`Revisar: ${about.title}`}
                        >
                          Revisar
                        </Link>
                      }
                    />
                  );
                })}
              </Rows>
            ) : (
              <Empty>No hay propuestas esperando revisión.</Empty>
            )}
          </Section>

          <Section
            id="attention-problems"
            title="Por resolver"
            description="Problemas que pueden hacer que una consulta falle o quede sin respaldo."
            action={<Link href="/admin/assurance">Controles de calidad</Link>}
          >
            {urgent.length || connectorAttention > 0 || unhealthy.length ? (
              <Rows>
                {unhealthy.length ? (
                  <Row
                    title={
                      <Link href="/admin/health">
                        {count(
                          unhealthy.length,
                          "base no tiene la búsqueda al día",
                          "bases no tienen la búsqueda al día",
                        )}
                      </Link>
                    }
                    status={<Status tone="attention">Desactualizada</Status>}
                    summary="Los últimos cambios aprobados pueden no aparecer todavía en las búsquedas."
                    action={
                      <Link className="button" href="/admin/health">
                        Ver salud
                      </Link>
                    }
                  />
                ) : null}
                {connectorAttention > 0 ? (
                  <Row
                    title={
                      <Link href="/admin/connectors">
                        {count(
                          connectorAttention,
                          "aviso de un conector sin aplicar",
                          "avisos de conectores sin aplicar",
                        )}
                      </Link>
                    }
                    status={<Status tone="attention">Pendiente</Status>}
                    summary="La información de esa herramienta externa puede estar anticuada."
                    action={
                      <Link className="button" href="/admin/connectors">
                        Ver conectores
                      </Link>
                    }
                  />
                ) : null}
                {urgent.slice(0, 5).map(({ finding, count: times }) => {
                  const about = describeFinding(finding.code, finding.summary);
                  return (
                    <Row
                      key={finding.code}
                      title={<Link href="/admin/assurance">{about.title}</Link>}
                      status={
                        <Status
                          tone={
                            finding.severity === "CRITICAL"
                              ? "critical"
                              : "attention"
                          }
                        >
                          Gravedad {codeLabel(finding.severity).toLowerCase()}
                        </Status>
                      }
                      summary={about.impact}
                      meta={[
                        times > 1 ? `${times} casos` : null,
                        `Visto el ${dateTimeLabel(finding.last_seen_at)}`,
                      ]}
                      action={
                        <Link
                          className="button"
                          href="/admin/assurance"
                          aria-label={`Examinar: ${about.title}`}
                        >
                          Examinar
                        </Link>
                      }
                    />
                  );
                })}
              </Rows>
            ) : (
              <Empty>No hay problemas de gravedad alta abiertos.</Empty>
            )}
          </Section>
        </div>

        <div>
          <Section id="home-sessions" title="En marcha">
            {home.activeSessions.length ? (
              <Rows>
                {home.activeSessions.slice(0, 4).map((session) => {
                  const handoff = home.recentHandoffs.find(
                    (item) => item.session_id === session.id,
                  );
                  return (
                    <Row
                      key={session.id}
                      title={
                        <Link href={`/sessions/${session.id}`}>
                          {session.purpose}
                        </Link>
                      }
                      summary={
                        typeof handoff?.payload?.summary === "string"
                          ? `Último traspaso: ${handoff.payload.summary}`
                          : null
                      }
                      meta={[
                        count(
                          session.active_participants,
                          "participante",
                          "participantes",
                        ),
                        dateTimeLabel(session.updated_at),
                      ]}
                    />
                  );
                })}
              </Rows>
            ) : (
              <Empty>No hay sesiones de trabajo abiertas.</Empty>
            )}
          </Section>

          {work.length ? (
            <Section id="home-work" title="Trabajo vinculado">
              <Rows>
                {work.slice(0, 5).map((item) => (
                  <Row
                    key={item.id}
                    title={
                      <Link href={`/work/${item.id}`}>{workTitle(item)}</Link>
                    }
                    meta={[item.provider]}
                  />
                ))}
              </Rows>
            </Section>
          ) : null}

          <Section
            id="home-system"
            title="Sistema"
            action={<Link href="/admin/health">Ver salud</Link>}
          >
            <dl className="facts">
              <dt>Búsqueda</dt>
              <dd>
                {unhealthy.length ? (
                  <Status tone="attention">
                    {home.freshness.length - unhealthy.length} de{" "}
                    {home.freshness.length} bases al día
                  </Status>
                ) : (
                  <Status tone="ok">
                    {count(
                      home.freshness.length,
                      "base al día",
                      "bases al día",
                    )}
                  </Status>
                )}
              </dd>
              <dt>Federación</dt>
              <dd>
                {!home.federation.length ? (
                  <Status tone="quiet">Sin otros nodos</Status>
                ) : degraded > 0 || paused > 0 ? (
                  <>
                    <Status tone="attention">Parcial</Status>
                    <br />
                    <small>
                      {count(degraded, "nodo con fallo", "nodos con fallo")},
                      conexiones en pausa {paused}
                    </small>
                    <TechDetails
                      items={[["Códigos", failureCodes.join(", ")]]}
                    />
                  </>
                ) : (
                  <Status tone="ok">Al día</Status>
                )}
              </dd>
            </dl>
          </Section>
        </div>
      </div>
    </main>
  );
}
