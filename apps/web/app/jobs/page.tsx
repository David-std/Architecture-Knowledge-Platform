import Link from "next/link";
import {
  Empty,
  PageHeader,
  Row,
  Rows,
  Section,
  Status,
  TechDetails,
} from "../components/ui";
import { akp, akpOptional } from "../../lib/api";
import { jobState, waitsForPerson } from "../../lib/job-state";
import {
  isFinished,
  jobFailure,
  jobNextStep,
  jobTitle,
  lastSignal,
} from "../../lib/job-view";
import { dateText } from "../../lib/knowledge-words";
import { dateTimeLabel } from "../../lib/labels";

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

/** Jobs whose document and problem are read one by one; the list has neither. */
const DETAILED = 25;

const NEEDS_YOU = new Set(["REVIEW_REQUIRED", "FAILED", "QUARANTINED"]);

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
  const row = (job: JobRow) => (
    <JobItem key={job.id} job={job} detail={details.get(job.id) ?? null} />
  );
  const needsYou = jobs.filter((job) => NEEDS_YOU.has(job.state));
  const running = jobs.filter(
    (job) => !NEEDS_YOU.has(job.state) && !isFinished(job),
  );
  const finished = jobs.filter(
    (job) => !NEEDS_YOU.has(job.state) && isFinished(job),
  );
  return (
    <main>
      <PageHeader
        title="Procesamiento"
        description="Qué pasa con cada documento desde que se añade hasta que se puede buscar."
        actions={
          <Link className="button" href="/ingest">
            Añadir fuentes
          </Link>
        }
      />
      {jobs.length ? (
        <>
          <Section
            id="jobs-needs"
            title={`Necesitan a alguien (${needsYou.length})`}
            description="Esperan una revisión o tuvieron un problema."
          >
            {needsYou.length ? (
              <Rows>{needsYou.map(row)}</Rows>
            ) : (
              <Empty>Ningún documento espera nada de ti.</Empty>
            )}
          </Section>
          {running.length ? (
            <Section id="jobs-running" title={`En curso (${running.length})`}>
              <Rows>{running.map(row)}</Rows>
            </Section>
          ) : null}
          {finished.length ? (
            <Section
              id="jobs-finished"
              title={`Terminados (${finished.length})`}
            >
              <Rows>{finished.map(row)}</Rows>
            </Section>
          ) : null}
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
    <Row
      title={<Link href={href}>{name}</Link>}
      status={<Status tone={state.tone}>{state.label}</Status>}
      summary={
        failure?.message
          ? `Problema: ${failure.message}`
          : waitsForPerson(job.state)
            ? "Ya se leyó y su propuesta está lista. No está atascado."
            : isFinished(job)
              ? null
              : jobNextStep(job.state, cancelled)
      }
      meta={[
        added ? `Añadido el ${dateTimeLabel(added)}` : null,
        signal ? `Última actividad el ${dateTimeLabel(signal)}` : null,
        job.attempts > 0
          ? `${job.attempts} de ${job.max_attempts} intentos fallidos`
          : null,
      ]}
      detail={
        <TechDetails
          items={[
            ["Trabajo", job.id],
            ["Estado", job.state],
            ["Código del problema", failure?.code],
          ]}
        />
      }
      action={
        waitsForPerson(job.state) && typeof review === "string" ? (
          <Link
            className="button-primary"
            href={`/reviews/${encodeURIComponent(review)}`}
            aria-label={`Revisar la propuesta de ${name}`}
          >
            Revisar la propuesta
          </Link>
        ) : (
          <Link
            className="button"
            href={href}
            aria-label={`Ver el procesamiento de ${name}`}
          >
            Ver
          </Link>
        )
      }
    />
  );
}
