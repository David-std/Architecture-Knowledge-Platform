import { can } from "../../../lib/can";
import { t } from "../../../lib/i18n";
import { InBase } from "../../components/base-menu";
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
import { ConfirmSubmit } from "../../components/confirm-submit";
import { cancelJob, retryJob } from "../actions";
import { akpPage } from "../../../lib/api";
import { jobState, waitsForPerson } from "../../../lib/job-state";
import {
  isFinished,
  jobEventLabel,
  jobFailure,
  jobNextStep,
  jobTitle,
  lastSignal,
  mayRetry,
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
    vault_id?: string | null;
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
  const review = text(job.stage_outputs?.reviewId);
  const source = text(job.stage_outputs?.sourceId);
  const active = Boolean(job.lease_owner) && !isFinished(job);

  return (
    <main>
      <InBase id={job.vault_id} />
      <PageHeader
        title={jobTitle(outbox) ?? t("Documento sin título registrado")}
        state={
          <>
            <Status tone={state.tone}>{state.label}</Status>
            {dateText(job.created_at) ? (
              <span>
                {t("Añadido el ")}
                {dateTimeLabel(job.created_at)}
              </span>
            ) : null}
          </>
        }
        actions={
          <>
            {!isFinished(job) && !waitsForPerson(job.state) ? (
              <form action={cancelJob}>
                <input type="hidden" name="jobId" value={job.id} />
                <ConfirmSubmit
                  label={t("Cancelar")}
                  question={t("¿Dejar de procesar este documento?")}
                  confirmLabel={t("Sí, cancelar")}
                />
              </form>
            ) : null}
            {mayRetry(job.state, cancelled) && (await can("source:write")) ? (
              <form action={retryJob}>
                <input type="hidden" name="jobId" value={job.id} />
                <button type="submit" className="button-primary">
                  {t("Reintentar")}
                </button>
              </form>
            ) : null}
            {source ? (
              <Link
                className="button"
                href={`/sources/${encodeURIComponent(source)}`}
              >
                {t("Leer el documento")}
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
                  ? (await can("knowledge:review"))
                    ? t("Revisar la propuesta")
                    : t("Leer la propuesta")
                  : t("Ver la revisión")}
              </Link>
            ) : null}
          </>
        }
      />

      {failure ? (
        <Notice tone="critical" title={t("Hubo un problema")} role="alert">
          <p>{failure.message ?? t("No quedó registrado un mensaje.")}</p>
          <p>
            {retry
              ? t`Se volverá a intentar solo a partir del ${dateTimeLabel(retry)}.`
              : isFinished(job)
                ? t("No se volverá a intentar solo.")
                : t("No hay un nuevo intento con fecha.")}{" "}
            {t("Lleva ")}
            {job.attempts}
            {t(" de ")}
            {job.max_attempts}
            {t(" intentos fallidos.")}
          </p>
        </Notice>
      ) : null}

      <div className="columns">
        <Section id="job-steps" title={t("Pasos")}>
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
            <Empty>{t("Todavía no hay pasos registrados.")}</Empty>
          )}
        </Section>

        <aside className="aside" aria-label={t("Situación del trabajo")}>
          <dl className="aside-facts">
            <dt>{t("Qué toca ahora")}</dt>
            <dd>{jobNextStep(job.state, cancelled)}</dd>
            {active ? (
              <>
                <dt>{t("Ahora")}</dt>
                <dd>
                  {t("Se está procesando")}
                  {signal ? t`. Última señal el ${dateTimeLabel(signal)}` : ""}.
                </dd>
              </>
            ) : null}
            {!failure && retry ? (
              <>
                <dt>{t("Siguiente intento")}</dt>
                <dd>
                  {t("A partir del ")}
                  {dateTimeLabel(retry)}
                </dd>
              </>
            ) : null}
            {!failure && job.attempts > 0 ? (
              <>
                <dt>{t("Intentos fallidos")}</dt>
                <dd>
                  {job.attempts}
                  {t(" de ")}
                  {job.max_attempts}
                </dd>
              </>
            ) : null}
          </dl>
        </aside>
      </div>

      <Section id="job-technical" title={t("Detalles técnicos")}>
        <div className="row-detail">
          <TechDetails
            summary={t("Reserva y reintentos")}
            items={[
              [t("Trabajo"), job.id],
              [t("Estado"), job.state],
              [
                t("Intentos fallidos"),
                t`${job.attempts} de ${job.max_attempts}`,
              ],
              [t("Procesado por"), job.lease_owner],
              [t("Reservado hasta"), job.lease_expires_at],
              [t("Última señal"), job.heartbeat_at],
              [t("Última modificación"), job.updated_at],
              [t("Próximo intento guardado"), job.next_attempt_at],
              [t("Cancelado"), job.cancelled_at],
            ]}
          />
          {failure ? (
            <TechDetails
              summary={t("Error registrado")}
              items={[
                [t("Código"), failure.code],
                [t("Etapa"), failure.stage],
                [t("Se puede reintentar"), failure.retryable],
              ]}
            >
              <RawData
                name={t("Error completo")}
                file="error.json"
                value={JSON.stringify(job.error, null, 2)}
              />
            </TechDetails>
          ) : null}
          <TechDetails
            summary={t`Avisos a otros componentes (${outbox.length})`}
          >
            {outbox.map((event) => (
              <OutboxNotice key={event.event_id} event={event} />
            ))}
          </TechDetails>
          <TechDetails summary={t("Registros completos")}>
            <RawData
              name={`Pasos (${events.length})`}
              file="pasos.json"
              value={JSON.stringify(events, null, 2)}
            />
            <RawData
              name={t("Todo el trabajo")}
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
    <article className="drawer-group">
      <h3>{event.event_type}</h3>
      <p className="muted">
        {dateText(event.occurred_at)
          ? t`Emitido el ${dateTimeLabel(event.occurred_at)}. `
          : ""}
        {event.causation_id ? (
          <>
            {t("Causado por ")}
            <code>{event.causation_id}</code>.
          </>
        ) : (
          t("No lo causó otro aviso.")
        )}
      </p>
      {deliveries.length ? (
        <table className="stack-table">
          <thead>
            <tr>
              <th>{t("Destinatario")}</th>
              <th>{t("Estado")}</th>
              <th>{t("Intentos")}</th>
              <th>{t("Horas guardadas")}</th>
            </tr>
          </thead>
          <tbody>
            {deliveries.map((delivery, index) => (
              <tr key={`${delivery.consumer ?? "delivery"}-${index}`}>
                <td data-label={t("Destinatario")}>
                  {delivery.consumer ?? "—"}
                </td>
                <td data-label={t("Estado")}>
                  <code>{delivery.status ?? "—"}</code>
                </td>
                <td data-label={t("Intentos")}>{delivery.attempts ?? 0}</td>
                <td data-label={t("Horas guardadas")}>
                  {t("Siguiente intento: ")}
                  {dateTimeLabel(delivery.nextAttemptAt)}
                  <br />
                  {t("Reservado hasta: ")}
                  {dateTimeLabel(delivery.leaseExpiresAt)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">{t("Sin entregas registradas.")}</p>
      )}
    </article>
  );
}
