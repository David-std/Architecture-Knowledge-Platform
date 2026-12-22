import { RawData } from "../../components/raw-data";
import Link from "next/link";
import {
  Empty,
  Notice,
  PageHeader,
  Section,
  Status,
  TechDetails,
} from "../../components/ui";
import { akpPage } from "../../../lib/api";
import { jobState, waitsForPerson } from "../../../lib/job-state";
import {
  isFinished,
  jobEventLabel,
  jobFailure,
  jobNextStep,
  jobTitle,
  lastSignal,
  nextRetry,
} from "../../../lib/job-view";
import { dateText } from "../../../lib/knowledge-words";
import { dateTimeLabel } from "../../../lib/labels";

interface JobEvent {
  id: string | number;
  state: string;
  event_type: string;
  payload?: Record<string, unknown>;
  created_at?: string;
}

interface OutboxEvent {
  event_id: string;
  event_type: string;
  causation_id?: string | null;
  occurred_at?: string;
  payload?: unknown;
  deliveries?: Array<{
    consumer?: string;
    status?: string;
    attempts?: number;
    nextAttemptAt?: string | null;
    leaseExpiresAt?: string | null;
    lastError?: unknown;
  }>;
}

interface OperatorJobResponse {
  job: {
    id: string;
    state: string;
    attempts: number;
    max_attempts: number;
    lease_owner?: string | null;
    lease_expires_at?: string | null;
    heartbeat_at?: string | null;
    next_attempt_at?: string | null;
    cancelled_at?: string | null;
    error?: unknown;
    result?: unknown;
    created_at?: string;
    updated_at?: string;
    stage_outputs?: Record<string, unknown>;
  };
  events: JobEvent[];
  outbox: OutboxEvent[];
}

const text = (value: unknown) =>
  typeof value === "string" && value ? value : null;

export default async function JobPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const result = await akpPage<OperatorJobResponse>(
    `/v1/operator/jobs/${encodeURIComponent(id)}`,
  );
  const { job, events, outbox } = result;
  const cancelled = Boolean(dateText(job.cancelled_at));
  const state = jobState(cancelled ? "CANCELLED" : job.state);
  const failure = jobFailure(job.error);
  const signal = lastSignal(job);
  const retry = nextRetry(job);
  const last = events.at(-1);
  const review = text(job.stage_outputs?.reviewId);
  const source = text(job.stage_outputs?.sourceId);
  const active = Boolean(job.lease_owner) && !isFinished(job);

  return (
    <main>
      <PageHeader
        title={jobTitle(outbox) ?? "Documento sin título registrado"}
        state={
          <>
            <Status tone={state.tone}>{state.label}</Status>
            {dateText(job.created_at) ? (
              <span>Añadido el {dateTimeLabel(job.created_at)}</span>
            ) : null}
          </>
        }
        actions={
          <>
            {source ? (
              <Link
                className="button"
                href={`/sources/${encodeURIComponent(source)}`}
              >
                Leer el documento
              </Link>
            ) : null}
            {review ? (
              <Link
                className={
                  waitsForPerson(job.state) ? "button-primary" : "button"
                }
                href={`/reviews/${encodeURIComponent(review)}`}
              >
                {waitsForPerson(job.state)
                  ? "Revisar la propuesta"
                  : "Ver la revisión"}
              </Link>
            ) : null}
          </>
        }
      />

      {failure ? (
        <Notice tone="critical" title="Hubo un problema" role="alert">
          <p>{failure.message ?? "No quedó registrado un mensaje."}</p>
          <p>
            {retry
              ? `Se volverá a intentar solo a partir del ${dateTimeLabel(retry)}.`
              : isFinished(job)
                ? "No se volverá a intentar solo."
                : "No hay un nuevo intento con fecha."}{" "}
            Lleva {job.attempts} de {job.max_attempts} intentos fallidos.
          </p>
        </Notice>
      ) : null}

      <div className="job">
        <Section id="job-steps" title="Pasos">
          {events.length ? (
            <ol className="job-steps">
              {events.map((event) => (
                <li key={String(event.id)}>
                  <span
                    className={
                      event.event_type.endsWith("_FAILED") ||
                      ["FAILED", "QUARANTINED"].includes(event.state)
                        ? "is-problem"
                        : undefined
                    }
                  >
                    {jobEventLabel(event.event_type, event.state)}
                  </span>
                  {dateText(event.created_at) ? (
                    <time dateTime={event.created_at}>
                      {dateTimeLabel(event.created_at)}
                    </time>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : (
            <Empty>Todavía no hay pasos registrados.</Empty>
          )}
        </Section>

        <aside className="side-panel" aria-label="Situación del trabajo">
          <dl className="aside-facts">
            <dt>Qué toca ahora</dt>
            <dd>{jobNextStep(job.state, cancelled)}</dd>
            <dt>Lo último que pasó</dt>
            <dd>
              {last
                ? `${jobEventLabel(last.event_type, last.state)}${
                    dateText(last.created_at)
                      ? `, el ${dateTimeLabel(last.created_at)}`
                      : ""
                  }`
                : "No hay pasos registrados."}
            </dd>
            {active ? (
              <>
                <dt>Ahora</dt>
                <dd>
                  Se está procesando
                  {signal ? `. Última señal el ${dateTimeLabel(signal)}` : ""}.
                </dd>
              </>
            ) : null}
            {!failure && retry ? (
              <>
                <dt>Siguiente intento</dt>
                <dd>A partir del {dateTimeLabel(retry)}</dd>
              </>
            ) : null}
            {!failure && job.attempts > 0 ? (
              <>
                <dt>Intentos fallidos</dt>
                <dd>
                  {job.attempts} de {job.max_attempts}
                </dd>
              </>
            ) : null}
          </dl>
        </aside>
      </div>

      <Section
        id="job-technical"
        title="Datos técnicos"
        description="Para quien administra el servidor. Las horas son las que guarda el sistema y no siempre anuncian algo que vaya a ocurrir."
      >
        <div className="row-detail">
          <TechDetails
            summary="Reserva y reintentos"
            items={[
              ["Trabajo", job.id],
              ["Estado", job.state],
              ["Intentos fallidos", `${job.attempts} de ${job.max_attempts}`],
              ["Procesado por", job.lease_owner],
              ["Reservado hasta", job.lease_expires_at],
              ["Última señal", job.heartbeat_at],
              ["Última modificación", job.updated_at],
              ["Próximo intento guardado", job.next_attempt_at],
              ["Cancelado", job.cancelled_at],
            ]}
          />
          {failure ? (
            <TechDetails
              summary="Error registrado"
              items={[
                ["Código", failure.code],
                ["Etapa", failure.stage],
                ["Se puede reintentar", failure.retryable],
              ]}
            >
              <RawData
                name="Error completo"
                file="error.json"
                value={JSON.stringify(job.error, null, 2)}
              />
            </TechDetails>
          ) : null}
          <TechDetails
            summary={`Avisos a otros componentes (${outbox.length})`}
          >
            {outbox.map((event) => (
              <OutboxNotice key={event.event_id} event={event} />
            ))}
          </TechDetails>
          <TechDetails summary="Registros completos">
            <RawData
              name={`Pasos (${events.length})`}
              file="pasos.json"
              value={JSON.stringify(events, null, 2)}
            />
            <RawData
              name="Todo el trabajo"
              file="trabajo.json"
              value={JSON.stringify(result, null, 2)}
            />
          </TechDetails>
        </div>
      </Section>
    </main>
  );
}

function OutboxNotice({ event }: { event: OutboxEvent }) {
  const deliveries = event.deliveries ?? [];
  return (
    <article className="section-body">
      <h3>{event.event_type}</h3>
      <p className="muted">
        {dateText(event.occurred_at)
          ? `Emitido el ${dateTimeLabel(event.occurred_at)}. `
          : ""}
        {event.causation_id ? (
          <>
            Causado por <code>{event.causation_id}</code>.
          </>
        ) : (
          "No lo causó otro aviso."
        )}
      </p>
      {deliveries.length ? (
        <table className="stack-table">
          <thead>
            <tr>
              <th>Destinatario</th>
              <th>Estado</th>
              <th>Intentos</th>
              <th>Horas guardadas</th>
            </tr>
          </thead>
          <tbody>
            {deliveries.map((delivery, index) => (
              <tr key={`${delivery.consumer ?? "delivery"}-${index}`}>
                <td data-label="Destinatario">{delivery.consumer ?? "—"}</td>
                <td data-label="Estado">
                  <code>{delivery.status ?? "—"}</code>
                </td>
                <td data-label="Intentos">{delivery.attempts ?? 0}</td>
                <td data-label="Horas guardadas">
                  Siguiente intento: {dateTimeLabel(delivery.nextAttemptAt)}
                  <br />
                  Reservado hasta: {dateTimeLabel(delivery.leaseExpiresAt)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">Sin entregas registradas.</p>
      )}
    </article>
  );
}
