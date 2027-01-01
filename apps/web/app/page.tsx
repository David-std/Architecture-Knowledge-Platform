import { can } from "../lib/can";
import { IfMay } from "./components/if-may";
import { NoBase } from "./components/no-base";
import { t } from "../lib/i18n";
import type { ReactNode } from "react";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { akp, akpOptional, akpVaults } from "../lib/api";
import { dateText, documentTypeLabel } from "../lib/knowledge-words";
import { describeFinding } from "../lib/findings";
import { codeLabel, relativeTime, timeAgo } from "../lib/labels";
import { decisionReason } from "../lib/team-policies";
import { describeReview } from "../lib/review-title";
import { Scene } from "./components/artwork-cover";
import { Icon, type IconName } from "./components/icons";
import { OfBase } from "./components/of-base";
import { Empty, PageHeader, Status, TechDetails } from "./components/ui";
import { ProposalExcerpt } from "./reviews/excerpt";

type ReviewRow = {
  id: string;
  status: string;
  author_id?: string | null;
  decision_reason?: string | null;
  author_name?: string | null;
  impact_manifest: Record<string, unknown>;
  updated_at: string;
  decision_at?: string | null;
};

type DocumentList = {
  total: number;
  documents: Array<{
    id: string;
    title: string;
    path: string;
    type: string;
    updated_at?: unknown;
  }>;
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
  /** Whether the process that reads files and prepares the search runs. */
  workerOk?: boolean;
  generatedAt: string;
  projects: Array<{ id: string }>;
  goals: WorkObject[];
  workItems: WorkObject[];
  pullRequests: WorkObject[];
  incidentsAndDeployments: WorkObject[];
  pendingReviews: Review[];
  assuranceFindings: Finding[];
  activeSessions: Session[];
  recentHandoffs: Array<{
    id: string | number;
    session_id: string;
    payload?: {
      toUserId?: unknown;
      summary?: unknown;
      remaining?: unknown;
      questions?: unknown;
    };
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

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ bases?: string }>;
}) {
  const [{ bases }, registry] = await Promise.all([
    searchParams,
    akpVaults<{ id: string; name: string }>(),
  ]);
  const [decides, curates, administers, proposes] = await Promise.all([
    can("knowledge:review"),
    can("knowledge:curate"),
    can("admin"),
    can("knowledge:propose"),
  ]);
  const everyBase = bases === "todas";
  const inUse = registry.chosen ? registry.vaults[0] : undefined;
  const only = inUse && !everyBase ? `?vaultId=${inUse.id}` : "";
  let home: WorkspaceHome | null = null;
  try {
    home = await akpOptional<WorkspaceHome>(
      `/v1/operator/workspace-home${only}`,
    );
  } catch (caught) {
    unstable_rethrow(caught);
  }

  if (!home) {
    return (
      <main>
        <PageHeader title={t("Inicio")} />
        <NoBase scene="gate" />
      </main>
    );
  }

  const [{ reviews }, me] = await Promise.all([
    akp<{ reviews: ReviewRow[] }>(`/v1/reviews${only}`),
    akp<{ actor: { id?: string } | null }>("/v1/operator/me"),
  ]);
  const vaults = only ? registry.vaults.slice(0, 1) : registry.vaults;
  const shelves = await Promise.all(
    vaults.slice(0, 12).map(async (vault) => ({
      vault,
      list: await akpOptional<DocumentList>(
        `/v1/vaults/${encodeURIComponent(vault.id)}/documents?limit=4`,
      ),
    })),
  );
  const documents = shelves.reduce(
    (sum, { list }) => sum + (list?.total ?? 0),
    0,
  );
  const latest = shelves
    .flatMap(({ vault, list }) =>
      (list?.documents ?? []).map((document) => ({
        ...document,
        base: vault.name,
        when: dateText(document.updated_at) ?? "",
      })),
    )
    .sort((left, right) => right.when.localeCompare(left.when))
    .slice(0, 4);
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
  const urgent = findings.filter(
    ({ finding }) => curates && ["CRITICAL", "HIGH"].includes(finding.severity),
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
  // Proposed by whoever looks, and sent back to be changed.
  const returned = reviews.filter(
    (review) =>
      review.status === "CHANGES_REQUESTED" &&
      Boolean(me.actor?.id) &&
      review.author_id === me.actor?.id,
  );
  const tasks: Task[] = [
    ...returned.slice(0, 3).map((review): Task => {
      const about = describeReview(review);
      return {
        key: review.id,
        icon: "draft",
        href: `/reviews/${review.id}`,
        title: about.title,
        why:
          decisionReason(review.decision_reason) ?? about.reason ?? about.kind,
        state: <Status tone="attention">{t("Piden cambios")}</Status>,
        when: review.updated_at,
      };
    }),
    ...rest.slice(0, 3).map((review): Task => {
      const about = describeReview(review);
      return {
        key: review.id,
        icon: "review",
        href: `/reviews/${review.id}`,
        title: about.title,
        why: about.reason ?? about.kind,
        state: <Status tone="attention">{t("Por revisar")}</Status>,
        when: review.updated_at,
      };
    }),
    // Only what whoever looks can put right.
    ...(administers && home.workerOk === false
      ? [
          {
            key: "worker",
            icon: "health" as const,
            href: "/admin/health",
            title: t("Los trabajos en segundo plano están parados"),
            why: t(
              "Lo que se suba o se apruebe no aparecerá en las búsquedas hasta que vuelvan.",
            ),
            state: <Status tone="critical">{t("Parado")}</Status>,
            when: null,
          },
        ]
      : []),
    ...(administers && unhealthy.length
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
    ...(administers && connectorAttention > 0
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
  // What was decided stays where it was waiting, as done, and leaves its place
  // to what arrives: the less there is to do, the more of it shows.
  const done = reviews
    .filter((review) => ["APPROVED", "REJECTED"].includes(review.status))
    .map((review) => ({
      review,
      when: review.decision_at ?? review.updated_at,
    }))
    .sort((left, right) => right.when.localeCompare(left.when))
    .slice(0, Math.max(3, 8 - tasks.length - (first ? 3 : 0)));
  const total = tasks.length + pending.length - Math.min(rest.length, 3);
  const lead = first ? describeReview(first) : null;

  return (
    <main>
      <PageHeader
        title={t("Inicio")}
        description={
          total
            ? decides || curates
              ? t`${count(total, t("asunto espera"), t("asuntos esperan"))} una decisión o un arreglo.`
              : t`${count(total, t("propuesta espera"), t("propuestas esperan"))} revisión.`
            : proposes
              ? t(
                  "No hay nada pendiente. Puedes preguntar o escribir un documento.",
                )
              : t("No hay nada pendiente. Puedes preguntar lo que necesites.")
        }
      />
      {registry.vaults.length > 1 ? (
        <OfBase name={inUse?.name} all={everyBase} href="/" />
      ) : null}

      <div className="columns">
        <div className="home-main">
          {first && lead ? (
            <section className="lead" aria-labelledby="lead-title">
              <p className="lead-kind">
                {decides
                  ? t("Lo primero: decidir si se publica")
                  : t("Espera revisión")}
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
                  {decides ? t("Leer y decidir") : t("Leer la propuesta")}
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
            <section className="section queue" aria-labelledby="queue-title">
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
          ) : first || done.length ? null : (
            <Empty
              action={
                <IfMay permission="knowledge:propose">
                  <Link className="button" href="/author">
                    {t("Escribir un documento")}
                  </Link>
                </IfMay>
              }
            >
              {t(
                "No hay propuestas por revisar ni problemas de gravedad alta.",
              )}
            </Empty>
          )}

          {done.length ? (
            <section className="section queue is-done" aria-labelledby="done">
              <h2 id="done">
                {t("Hecho")}
                <Link href="/reviews?grupo=procesadas">{t("Ver todo")}</Link>
              </h2>
              <ul>
                {done.map(({ review, when }) => {
                  const about = describeReview(review);
                  return (
                    <li key={review.id}>
                      <Link href={`/reviews/${review.id}`}>
                        <Icon name="approved" size={18} />
                        <span className="queue-text">
                          <strong>{about.title}</strong>
                          <span>{about.kind}</span>
                        </span>
                        {review.status === "APPROVED" ? (
                          <Status tone="ok">{t("Publicado")}</Status>
                        ) : (
                          <Status tone="quiet">{t("Rechazado")}</Status>
                        )}
                        <time dateTime={when}>{relativeTime(when)}</time>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </div>

        <aside
          className="aside has-scene"
          aria-label={t("En marcha y sistema")}
        >
          <Scene name="lookout" />
          {vaults.length ? (
            <section aria-labelledby="home-ask">
              <h2 id="home-ask">{t("Preguntar a lo que sabe el equipo")}</h2>
              <form action="/ask" className="home-ask">
                <input
                  name="pregunta"
                  required
                  maxLength={2000}
                  aria-labelledby="home-ask"
                  placeholder={t("¿Qué quieres saber?")}
                />
                <button
                  type="submit"
                  className="button-primary"
                  aria-label={t("Preguntar")}
                >
                  <Icon name="next" />
                </button>
              </form>
            </section>
          ) : null}

          {latest.length ? (
            <section aria-labelledby="home-latest">
              <h2 id="home-latest">
                {t("Lo último aprobado")}
                <Link href="/knowledge-bases">{t`Ver los ${documents}`}</Link>
              </h2>
              <ul className="links">
                {latest.map((document) => (
                  <li key={document.id}>
                    <Link
                      href={`/documents/${encodeURIComponent(document.id)}`}
                    >
                      {document.title || document.path}
                    </Link>
                    <time className="muted" dateTime={document.when}>
                      {document.when ? timeAgo(document.when) : ""}
                    </time>
                    <p className="muted">
                      {documentTypeLabel(document.type)}
                      {vaults.length > 1 ? `, ${document.base}` : ""}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {home.activeSessions.length ? (
            <section aria-labelledby="home-sessions">
              <h2 id="home-sessions">{t("En marcha")}</h2>
              <ul className="links">
                {home.activeSessions.slice(0, 3).map((session) => {
                  const payload = home.recentHandoffs.find(
                    (item) => item.session_id === session.id,
                  )?.payload;
                  const mine =
                    !!me.actor?.id && payload?.toUserId === me.actor.id;
                  const open =
                    texts(payload?.remaining).length +
                    texts(payload?.questions).length;
                  return (
                    <li key={session.id}>
                      <Link href={`/sessions/${session.id}`}>
                        {session.purpose}
                      </Link>
                      <time className="muted" dateTime={session.updated_at}>
                        {timeAgo(session.updated_at)}
                      </time>
                      {open || mine ? (
                        <p className="muted">
                          {mine ? <>{t("Te lo dejaron a ti.")} </> : null}
                          {!open
                            ? null
                            : count(
                                open,
                                t("cosa quedó abierta"),
                                t("cosas quedaron abiertas"),
                              )}
                        </p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          {work.length ? (
            <section aria-labelledby="home-work">
              <h2 id="home-work">{t("Trabajo vinculado")}</h2>
              <ul className="links">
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
              {administers ? (
                <Link href="/admin/health">{t("Ver salud")}</Link>
              ) : null}
            </h2>
            <dl className="aside-states">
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
              {home.federation.length ? (
                <>
                  <dt>{t("Federación")}</dt>
                  <dd>
                    {degraded > 0 || paused > 0 ? (
                      <Status tone="attention">{t("Parcial")}</Status>
                    ) : (
                      <Status tone="ok">{t("Al día")}</Status>
                    )}
                  </dd>
                </>
              ) : null}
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
