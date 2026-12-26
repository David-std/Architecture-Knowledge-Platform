import { can } from "../../lib/can";
import { IfMay } from "../components/if-may";
import { localized, t } from "../../lib/i18n";
import { Flow, type FlowStep } from "../components/flow";
import type { IconName } from "../components/icons";
import Link from "next/link";
import { Empty, PageHeader, Section, Status } from "../components/ui";
import { akp, akpOptional, akpVaults } from "../../lib/api";
import { OfBase } from "../components/of-base";
import { jobState, waitsForPerson } from "../../lib/job-state";
import {
  isFinished,
  jobFailure,
  jobTitle,
  lastSignal,
  mayRetry,
} from "../../lib/job-view";
import { dateText } from "../../lib/knowledge-words";
import { dateTimeLabel, timeAgo } from "../../lib/labels";
import { retryJob } from "./actions";

interface JobRow {
  id: string;
  state: string;
  attempts: number;
  max_attempts: number;
  created_at?: unknown;
  updated_at?: unknown;
}

interface JobDetail {
  job: JobRow & {
    error?: unknown;
    heartbeat_at?: unknown;
    cancelled_at?: unknown;
    stage_outputs?: { reviewId?: unknown } | null;
  };
  outbox: Array<{ event_type: string; payload?: unknown }>;
}

const PIPELINE: ReadonlyArray<{
  name: string;
  icon: IconName;
  states: readonly string[];
}> = localized(() => [
  {
    name: t("En cola"),
    icon: "source",
    states: ["RECEIVED", "HASHED", "STORED"],
  },
  { name: t("Leyendo"), icon: "search", states: ["NORMALIZING"] },
  {
    name: t("Preparando la propuesta"),
    icon: "draft",
    states: ["ANALYZING", "PLANNED", "DRAFTED", "VALIDATING"],
  },
  { name: t("Espera revisión"), icon: "review", states: ["REVIEW_REQUIRED"] },
  {
    name: t("Se puede buscar"),
    icon: "base",
    states: ["AUTO_APPROVED", "MERGED", "INDEXED", "EVALUATED", "COMPLETED"],
  },
]);

/** How many documents are at each step; people are what holds one of them. */
const pipeline = (jobs: readonly JobRow[]): FlowStep[] =>
  PIPELINE.map(({ name, icon, states }) => {
    const here = jobs.filter((job) => states.includes(job.state)).length;
    return {
      name,
      icon,
      note: here
        ? `${here} ${here === 1 ? t("documento") : t("documentos")}`
        : "—",
      stopped: here > 0 && states.some(waitsForPerson),
    };
  });

/** How many of each group the summary shows; the group's own view has more. */
const SUMMARY = 8;
/** Jobs whose document and problem are read one by one; the list has neither. */
const DETAILED = 40;

export default async function JobsPage({
  searchParams,
}: {
  searchParams: Promise<{ grupo?: string; bases?: string }>;
}) {
  const [{ grupo, bases }, registry] = await Promise.all([
    searchParams,
    akpVaults<{ id: string; name: string }>(),
  ]);
  const everyBase = bases === "todas";
  const inUse = registry.chosen ? registry.vaults[0] : undefined;
  const { jobs } = await akp<{ jobs: JobRow[] }>(
    `/v1/ingest${inUse && !everyBase ? `?vaultId=${inUse.id}` : ""}`,
  );
  const all = [
    {
      id: "problema",
      title: t("Con un problema"),
      jobs: jobs.filter((job) => ["FAILED", "QUARANTINED"].includes(job.state)),
    },
    {
      id: "revision",
      title: t("Esperan revisión"),
      jobs: jobs.filter((job) => waitsForPerson(job.state)),
    },
    {
      id: "curso",
      title: t("En curso"),
      jobs: jobs.filter(
        (job) => !waitsForPerson(job.state) && !isFinished(job),
      ),
    },
    {
      id: "terminados",
      title: t("Terminados"),
      jobs: jobs.filter(
        (job) =>
          isFinished(job) && !["FAILED", "QUARANTINED"].includes(job.state),
      ),
    },
  ].filter((group) => group.jobs.length);
  const only = all.find((group) => group.id === grupo);
  const groups = (only ? [only] : all).map((group) => ({
    ...group,
    shown: group.jobs.slice(0, only ? DETAILED : SUMMARY),
  }));
  const details = new Map(
    await Promise.all(
      groups
        .flatMap(({ shown }) => shown)
        .map(
          async (job) =>
            [
              job.id,
              await akpOptional<JobDetail>(
                `/v1/operator/jobs/${encodeURIComponent(job.id)}`,
              ),
            ] as const,
        ),
    ),
  );
  return (
    <main>
      <PageHeader
        title={t("Procesamiento")}
        help={t(
          "Qué pasa con cada documento desde que se añade hasta que se puede buscar.",
        )}
        actions={
          <>
            {only ? (
              <Link className="button" href="/jobs">
                {t("Ver el resumen")}
              </Link>
            ) : null}
            <IfMay permission="source:write">
              <Link className="button" href="/ingest">
                {t("Añadir fuentes")}
              </Link>
            </IfMay>
          </>
        }
      />
      <OfBase
        name={inUse?.name}
        all={everyBase}
        href={only ? `/jobs?grupo=${only}` : "/jobs"}
      />
      {jobs.length ? (
        <>
          {only ? null : (
            <Flow
              label={t("Cuántos hay en cada paso")}
              steps={pipeline(jobs)}
            />
          )}
          {groups.map((group) => (
            <Section
              key={group.id}
              id={`jobs-${group.id}`}
              title={
                <>
                  {group.title}{" "}
                  <span className="count">{group.jobs.length}</span>
                </>
              }
              action={
                !only && group.jobs.length > group.shown.length ? (
                  <Link
                    href={`/jobs?grupo=${group.id}`}
                    aria-label={t`Ver más: ${group.title}`}
                  >
                    {t("Ver más")}
                  </Link>
                ) : null
              }
            >
              <table className="stack-table jobs">
                <thead>
                  <tr>
                    <th>{t("Documento")}</th>
                    <th>{t("Etapa")}</th>
                    <th className="is-number">{t("Añadido")}</th>
                    <th className="is-number">{t("Última actividad")}</th>
                    <th>
                      <span className="visually-hidden">{t("Acción")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {group.shown.map((job) => (
                    <JobItem
                      key={job.id}
                      job={job}
                      detail={details.get(job.id) ?? null}
                    />
                  ))}
                </tbody>
              </table>
              {only && group.jobs.length > group.shown.length ? (
                <p className="muted">
                  {t`Se muestran los ${group.shown.length} más recientes.`}
                </p>
              ) : null}
            </Section>
          ))}
        </>
      ) : (
        <Empty
          scene="workshop"
          action={
            <IfMay permission="source:write">
              <Link className="button-primary" href="/ingest">
                {t("Añadir una fuente")}
              </Link>
            </IfMay>
          }
        >
          {t("Todavía no se ha añadido ningún documento en tus bases.")}
        </Empty>
      )}
    </main>
  );
}

async function JobItem({
  job,
  detail,
}: {
  job: JobRow;
  detail: JobDetail | null;
}) {
  const cancelled = Boolean(dateText(detail?.job.cancelled_at));
  const state = jobState(cancelled ? "CANCELLED" : job.state);
  const title = detail ? jobTitle(detail.outbox) : null;
  const failure = jobFailure(detail?.job.error);
  const added = dateText(detail?.job.created_at) ?? dateText(job.created_at);
  const signal = lastSignal(detail?.job ?? job);
  const review = detail?.job.stage_outputs?.reviewId;
  const name =
    title ??
    (detail ? t("Documento sin título registrado") : t`Trabajo ${job.id}`);
  const href = `/jobs/${encodeURIComponent(job.id)}`;
  return (
    <tr>
      <td data-label={t("Documento")}>
        <Link className="cell-title" href={href}>
          {name}
        </Link>
        {failure ? (
          <span className="cell-support is-problem">
            {failure.message ?? t("No quedó registrado el motivo.")}
          </span>
        ) : null}
      </td>
      <td data-label={t("Etapa")}>
        <Status tone={state.tone}>{state.label}</Status>
        {job.attempts > 0 ? (
          <span className="cell-support">
            {job.attempts}
            {t(" de ")}
            {job.max_attempts}
            {t(" intentos fallidos")}
          </span>
        ) : null}
      </td>
      <td className="is-number" data-label={t("Añadido")}>
        <When value={added} />
      </td>
      <td className="is-number" data-label={t("Última actividad")}>
        <When value={signal} />
      </td>
      <td className="is-action">
        {waitsForPerson(job.state) && typeof review === "string" ? (
          <Link
            className="button"
            href={`/reviews/${encodeURIComponent(review)}`}
            aria-label={t`Revisar la propuesta de ${name}`}
          >
            {(await can("knowledge:review")) ? t("Revisar") : t("Ver")}
          </Link>
        ) : mayRetry(job.state, cancelled) && (await can("source:write")) ? (
          <form action={retryJob}>
            <input type="hidden" name="jobId" value={job.id} />
            <button type="submit" aria-label={t`Reintentar ${name}`}>
              {t("Reintentar")}
            </button>
          </form>
        ) : null}
      </td>
    </tr>
  );
}

function When({ value }: { value: string | null }) {
  return value ? (
    <time dateTime={value} data-tip={dateTimeLabel(value)}>
      {timeAgo(value)}
    </time>
  ) : (
    "—"
  );
}
