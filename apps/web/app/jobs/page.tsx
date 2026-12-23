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
}> = [
  { name: "En cola", icon: "source", states: ["RECEIVED", "HASHED", "STORED"] },
  { name: "Leyendo", icon: "search", states: ["NORMALIZING"] },
  {
    name: "Preparando la propuesta",
    icon: "draft",
    states: ["ANALYZING", "PLANNED", "DRAFTED", "VALIDATING"],
  },
  { name: "Espera revisión", icon: "review", states: ["REVIEW_REQUIRED"] },
  {
    name: "Se puede buscar",
    icon: "base",
    states: ["AUTO_APPROVED", "MERGED", "INDEXED", "EVALUATED", "COMPLETED"],
  },
];

/** How many documents are at each step; people are what holds one of them. */
const pipeline = (jobs: readonly JobRow[]): FlowStep[] =>
  PIPELINE.map(({ name, icon, states }) => {
    const here = jobs.filter((job) => states.includes(job.state)).length;
    return {
      name,
      icon,
      note: here ? `${here} ${here === 1 ? "documento" : "documentos"}` : "—",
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
      title: "Con un problema",
      jobs: jobs.filter((job) => ["FAILED", "QUARANTINED"].includes(job.state)),
    },
    {
      id: "jobs-review",
      title: "Esperan revisión",
      note: "Ya se leyeron y su propuesta está lista: no están atascados.",
      jobs: jobs.filter((job) => waitsForPerson(job.state)),
    },
    {
      id: "jobs-running",
      title: "En curso",
      note: "Avanzan solos.",
      jobs: jobs.filter(
        (job) => !waitsForPerson(job.state) && !isFinished(job),
      ),
    },
    {
      id: "jobs-finished",
      title: "Terminados",
      jobs: jobs.filter(
        (job) =>
          isFinished(job) && !["FAILED", "QUARANTINED"].includes(job.state),
      ),
    },
  ].filter((group) => group.jobs.length);
  return (
    <main>
      <PageHeader
        title="Procesamiento"
        help="Qué pasa con cada documento desde que se añade hasta que se puede buscar."
        actions={
          <Link className="button" href="/ingest">
            Añadir fuentes
          </Link>
        }
      />
      {jobs.length ? (
        <>
          <Flow label="Cuántos hay en cada paso" steps={pipeline(jobs)} />
          <table className="stack-table jobs">
            <thead>
              <tr>
                <th>Documento</th>
                <th>Etapa</th>
                <th className="is-number">Añadido</th>
                <th className="is-number">Última actividad</th>
                <th>
                  <span className="visually-hidden">Acción</span>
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
            <p className="muted">Se muestran los 100 más recientes.</p>
          ) : null}
        </>
      ) : (
        <Empty
          action={
            <Link className="button-primary" href="/ingest">
              Añadir una fuente
            </Link>
          }
        >
          Todavía no se ha añadido ningún documento en tus bases.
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
    title ?? (detail ? "Documento sin título registrado" : `Trabajo ${job.id}`);
  const href = `/jobs/${encodeURIComponent(job.id)}`;
  return (
    <tr>
      <td data-label="Documento">
        <Link className="cell-title" href={href}>
          {name}
        </Link>
        {failure ? (
          <span className="cell-support is-problem">
            {failure.message ?? "No quedó registrado el motivo."}
          </span>
        ) : null}
      </td>
      <td data-label="Etapa">
        <Status tone={state.tone}>{state.label}</Status>
        {job.attempts > 0 ? (
          <span className="cell-support">
            {job.attempts} de {job.max_attempts} intentos fallidos
          </span>
        ) : null}
      </td>
      <td className="is-number" data-label="Añadido">
        <When value={added} />
      </td>
      <td className="is-number" data-label="Última actividad">
        <When value={signal} />
      </td>
      <td className="is-action">
        {waitsForPerson(job.state) && typeof review === "string" ? (
          <Link
            className="button"
            href={`/reviews/${encodeURIComponent(review)}`}
            aria-label={`Revisar la propuesta de ${name}`}
          >
            Revisar
          </Link>
        ) : (
          <Link
            className="button"
            href={href}
            aria-label={`Ver el procesamiento de ${name}`}
          >
            Ver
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
