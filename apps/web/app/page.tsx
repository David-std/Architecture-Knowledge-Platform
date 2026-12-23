import { t } from "../lib/i18n";
import type { ReactNode } from "react";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { akp, akpOptional } from "../lib/api";
import { describeFinding } from "../lib/findings";
import { codeLabel, relativeTime, timeAgo } from "../lib/labels";
import { describeReview } from "../lib/review-title";
import { Icon, type IconName } from "./components/icons";
import { Empty, PageHeader, Status, TechDetails } from "./components/ui";
import { ProposalExcerpt } from "./reviews/excerpt";

type ReviewRow = {
  id: string;
  status: string;
  author_name?: string | null;
  impact_manifest: Record<string, unknown>;
  updated_at: string;
  decision_at?: string | null;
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
  activeClaims: Array<{
    id: string;
    session_id: string;
    work_key: string;
    lease_expires_at: string;
    owner_principal_label: string | null;
  }>;
  recentHandoffs: Array<{
    id: string | number;
    session_id: string;
    payload?: { summary?: unknown; remaining?: unknown; questions?: unknown };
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

type Task = {
  key: string;
  icon: IconName;
  href: string;
  title: string;
  why: string | null;
  state: ReactNode;
  when: string | null;
};

const texts = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];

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
        <PageHeader title={t("Inicio")} />
        <Empty
          action={
            <Link className="button-primary" href="/getting-started">
              {t("Ver primeros pasos")}
            </Link>
          }
        >
          {t(
            "Tu cuenta todavía no tiene acceso a ninguna base de conocimiento. Pide acceso a quien administra el equipo o sigue los primeros pasos.",
          )}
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
  const [first, ...rest] = [...pending].sort((left, right) =>
    left.updated_at.localeCompare(right.updated_at),
  );
  const tasks: Task[] = [
    ...rest.map((review): Task => {
      const about = describeReview(review);
      return {
        key: review.id,
        icon: "review",
        href: `/reviews/${review.id}`,
        title: about.title,
        why: about.reason ?? t("Espera que alguien decida si se publica."),
        state: <Status tone="attention">{t("Por revisar")}</Status>,
        when: review.updated_at,
      };
    }),
    ...(unhealthy.length
      ? [
          {
            key: "indexes",
            icon: "health" as const,
            href: "/admin/health",
            title: count(
              unhealthy.length,
              t("base no tiene la búsqueda al día"),
              t("bases no tienen la búsqueda al día"),
            ),
            why: t(
              "Los últimos cambios aprobados pueden no aparecer en las búsquedas.",
            ),
            state: <Status tone="attention">{t("Desactualizada")}</Status>,
            when: null,
          },
        ]
      : []),
    ...(connectorAttention > 0
      ? [
          {
            key: "connectors",
            icon: "connector" as const,
            href: "/admin/connectors",
            title: count(
              connectorAttention,
              t("aviso de un conector sin aplicar"),
              t("avisos de conectores sin aplicar"),
            ),
            why: t(
              "La información de esa herramienta externa puede estar anticuada.",
            ),
            state: <Status tone="attention">{t("Pendiente")}</Status>,
            when: null,
          },
        ]
      : []),
    ...urgent.map(({ finding, count: times }): Task => {
      const about = describeFinding(finding.code, finding.summary);
      return {
        key: finding.code,
        icon: "quality",
        href: "/admin/assurance",
        title: times > 1 ? `${about.title} (${times})` : about.title,
        why: about.impact,
        state: (
          <Status
            tone={finding.severity === "CRITICAL" ? "critical" : "attention"}
          >
            {t("Gravedad ")}
            {codeLabel(finding.severity).toLowerCase()}
          </Status>
        ),
        when: finding.last_seen_at,
      };
    }),
  ];
  const published = reviews
    .filter((review) => review.status === "APPROVED")
    .map((review) => ({
      review,
      when: review.decision_at ?? review.updated_at,
    }))
    .sort((left, right) => right.when.localeCompare(left.when))
    .slice(0, 3);
  const total = tasks.length + (first ? 1 : 0);
  const lead = first ? describeReview(first) : null;

  return (
    <main>
      <PageHeader
        title={t("Inicio")}
        description={
          total
            ? t`${count(total, t("asunto espera"), t("asuntos esperan"))} una decisión o un arreglo.`
            : t(
                "No hay nada pendiente. Puedes consultar o proponer conocimiento.",
              )
        }
      />

      <div className="home">
        <div className="home-main">
          {first && lead ? (
            <section className="lead" aria-labelledby="lead-title">
              <p className="lead-kind">
                {t("Lo primero: decidir si se publica")}
                <span>
                  {lead.kind}, {timeAgo(first.updated_at)}
                </span>
              </p>
              <h2 id="lead-title">
                <Link href={`/reviews/${first.id}`}>{lead.title}</Link>
              </h2>
              <ProposalExcerpt reviewId={first.id} limit={1} />
              <div className="lead-foot">
                <Link className="button-primary" href={`/reviews/${first.id}`}>
                  {t("Leer y decidir")}
                </Link>
                <Link className="button" href="/reviews?grupo=pendientes">
                  {t("Ver las ")}
                  {pending.length}
                  {t(" pendientes")}
                </Link>
              </div>
            </section>
          ) : null}

          {tasks.length ? (
            <section className="queue" aria-labelledby="queue-title">
              <h2 id="queue-title">
                {first ? t("Después") : t("Por atender")}
              </h2>
              <ul>
                {tasks.map((task) => (
                  <li key={task.key}>
                    <Link href={task.href}>
                      <Icon name={task.icon} size={18} />
                      <span className="queue-text">
                        <strong>{task.title}</strong>
                        {task.why ? <span>{task.why}</span> : null}
                      </span>
                      {task.state}
                      <time dateTime={task.when ?? undefined}>
                        {task.when ? relativeTime(task.when) : ""}
                      </time>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : first ? null : (
            <Empty
              action={
                <Link className="button" href="/author">
                  {t("Proponer conocimiento")}
                </Link>
              }
            >
              {t(
                "No hay propuestas por revisar ni problemas de gravedad alta.",
              )}
            </Empty>
          )}
        </div>

        <aside className="home-side" aria-label={t("En marcha y sistema")}>
          <section aria-labelledby="home-sessions">
            <h2 id="home-sessions">{t("En marcha")}</h2>
            {home.activeSessions.length ? (
              home.activeSessions.slice(0, 3).map((session) => {
                const payload = home.recentHandoffs.find(
                  (item) => item.session_id === session.id,
                )?.payload;
                const remaining = texts(payload?.remaining);
                const questions = texts(payload?.questions);
                const claims = home.activeClaims.filter(
                  (claim) => claim.session_id === session.id,
                );
                return (
                  <article className="home-session" key={session.id}>
                    <h3>
                      <Link href={`/sessions/${session.id}`}>
                        {session.purpose}
                      </Link>
                    </h3>
                    <p className="muted">
                      {count(
                        session.active_participants,
                        t("participante"),
                        t("participantes"),
                      )}
                      {t(", actividad ")}
                      {timeAgo(session.updated_at)}
                    </p>
                    {typeof payload?.summary === "string" ? (
                      <p>{payload.summary}</p>
                    ) : null}
                    {remaining.length || questions.length ? (
                      <dl className="home-open">
                        <dt>{t("Quedó abierto en el último traspaso")}</dt>
                        {remaining.map((item, index) => (
                          <dd key={`r${index}`}>
                            <span>{t("Falta")}</span> {item}
                          </dd>
                        ))}
                        {questions.map((item, index) => (
                          <dd key={`q${index}`}>
                            <span>{t("Pregunta")}</span> {item}
                          </dd>
                        ))}
                      </dl>
                    ) : null}
                    {claims.length ? (
                      <dl className="home-open">
                        <dt>{t("Reservas de trabajo")}</dt>
                        {claims.slice(0, 3).map((claim) => (
                          <dd key={claim.id} className="home-claim">
                            <strong>
                              {claim.owner_principal_label ??
                                t("Sin nombre disponible")}
                            </strong>
                            <small>
                              {claim.work_key},{" "}
                              {new Date(claim.lease_expires_at) < new Date()
                                ? t("reserva vencida")
                                : t("reserva vigente")}
                            </small>
                          </dd>
                        ))}
                      </dl>
                    ) : null}
                  </article>
                );
              })
            ) : (
              <p className="muted">
                {t("No hay sesiones de trabajo abiertas.")}
              </p>
            )}
          </section>

          {published.length ? (
            <section aria-labelledby="home-published">
              <h2 id="home-published">
                {t("Publicado hace poco")}
                <Link href="/reviews?grupo=procesadas">{t("Ver todo")}</Link>
              </h2>
              <ul className="home-links">
                {published.map(({ review, when }) => (
                  <li key={review.id}>
                    <Link href={`/reviews/${review.id}`}>
                      {describeReview(review).title}
                    </Link>
                    <time className="muted" dateTime={when}>
                      {relativeTime(when)}
                    </time>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {work.length ? (
            <section aria-labelledby="home-work">
              <h2 id="home-work">{t("Trabajo vinculado")}</h2>
              <ul className="home-links">
                {work.slice(0, 5).map((item) => (
                  <li key={item.id}>
                    <Link href={`/work/${item.id}`}>{workTitle(item)}</Link>
                    <span className="muted">{item.provider}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section aria-labelledby="home-system">
            <h2 id="home-system">
              {t("Sistema")}
              <Link href="/admin/health">{t("Ver salud")}</Link>
            </h2>
            <dl className="home-system">
              <dt>{t("Búsqueda")}</dt>
              <dd>
                {unhealthy.length ? (
                  <Status tone="attention">
                    {home.freshness.length - unhealthy.length}
                    {t(" de")} {home.freshness.length}
                    {t(" al día")}
                  </Status>
                ) : (
                  <Status tone="ok">{t("Al día")}</Status>
                )}
              </dd>
              <dt>{t("Federación")}</dt>
              <dd>
                {!home.federation.length ? (
                  <Status tone="quiet">{t("Sin otros nodos")}</Status>
                ) : degraded > 0 || paused > 0 ? (
                  <Status tone="attention">{t("Parcial")}</Status>
                ) : (
                  <Status tone="ok">{t("Al día")}</Status>
                )}
              </dd>
            </dl>
            {degraded > 0 || paused > 0 ? (
              <TechDetails
                summary={t`${count(degraded, t("nodo con fallo"), t("nodos con fallo"))}, conexiones en pausa ${paused}`}
                items={[[t("Códigos"), failureCodes.join(", ")]]}
              />
            ) : null}
          </section>
        </aside>
      </div>
    </main>
  );
}
