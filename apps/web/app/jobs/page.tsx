import { localized, t } from "../../lib/i18n";
import { Flow, type FlowStep } from "../components/flow";
import type { IconName } from "../components/icons";
import Link from "next/link";
import { Empty, PageHeader, Status } from "../components/ui";
import { akp, akpOptional } from "../../lib/api";
import { jobState, waitsForPerson } from "../../lib/job-state";
import {
  isFinished,
  jobFailure,
  jobTitle,
  lastSignal,
} from "../../lib/job-view";
import { dateText } from "../../lib/knowledge-words";
import { dateTimeLabel, timeAgo } from "../../lib/labels";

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

/** Jobs whose document and problem are read one by one; the list has neither. */
const DETAILED = 25;

export default async function JobsPage() {
  const { jobs } = await akp<{ jobs: JobRow[] }>("/v1/ingest");
  const details = new Map(
    await Promise.all(
      jobs
        .slice(0, DETAILED)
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
  const groups = [
    {
      id: "jobs-problem",
      title: t("Con un problema"),
      jobs: jobs.filter((job) => ["FAILED", "QUARANTINED"].includes(job.state)),
    },
    {
      id: "jobs-review",
      title: t("Esperan revisión"),
      note: t("Ya se leyeron y su propuesta está lista: no están atascados."),
      jobs: jobs.filter((job) => waitsForPerson(job.state)),
    },
    {
      id: "jobs-running",
      title: t("En curso"),
      note: t("Avanzan solos."),
      jobs: jobs.filter(
        (job) => !waitsForPerson(job.state) && !isFinished(job),
      ),
    },
    {
      id: "jobs-finished",
      title: t("Terminados"),
      jobs: jobs.filter(
        (job) =>
          isFinished(job) && !["FAILED", "QUARANTINED"].includes(job.state),
      ),
    },
  ].filter((group) => group.jobs.length);
  return (
    <main>
      <PageHeader
        title={t("Procesamiento")}
        help={t(
          "Qué pasa con cada documento desde que se añade hasta que se puede buscar.",
        )}
        actions={
          <Link className="button" href="/ingest">
            {t("Añadir fuentes")}
          </Link>
        }
      />
      {jobs.length ? (
        <>
          <Flow label={t("Cuántos hay en cada paso")} steps={pipeline(jobs)} />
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
            {groups.map((group) => (
              <tbody key={group.id} aria-labelledby={group.id}>
                <tr className="table-group">
                  <th colSpan={5} scope="rowgroup" id={group.id}>
                    {group.title} <span>{group.jobs.length}</span>
                    {group.note ? <small>{group.note}</small> : null}
                  </th>
                </tr>
                {group.jobs.map((job) => (
                  <JobItem
                    key={job.id}
                    job={job}
                    detail={details.get(job.id) ?? null}
                  />
                ))}
              </tbody>
            ))}
          </table>
          {jobs.length >= 100 ? (
            <p className="muted">{t("Se muestran los 100 más recientes.")}</p>
          ) : null}
        </>
      ) : (
        <Empty
          action={
            <Link className="button-primary" href="/ingest">
              {t("Añadir una fuente")}
            </Link>
          }
        >
          {t("Todavía no se ha añadido ningún documento en tus bases.")}
        </Empty>
      )}
    </main>
  );
}

function JobItem({ job, detail }: { job: JobRow; detail: JobDetail | null }) {
  const cancelled = Boolean(dateText(detail?.job.cancelled_at));
  const state = jobState(cancelled ? "CANCELLED" : job.state);
  const title = detail ? jobTitle(detail.outbox) : null;
  const failure = jobFailure(detail?.job.error);
  const added = dateText(detail?.job.created_at) ?? dateText(job.created_at);
  const signal = lastSignal(detail?.job ?? job);
  const review = detail?.job.stage_outputs?.reviewId;
  // Only the first jobs are read in full; the others are named by their id.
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
            {t("Revisar")}
          </Link>
        ) : (
          <Link
            className="button"
            href={href}
            aria-label={t`Ver el procesamiento de ${name}`}
          >
            {t("Ver")}
          </Link>
        )}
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
