import { akp } from "../../../lib/api";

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
    updated_at?: string;
    stage_outputs?: Record<string, unknown>;
  };
  providerTasks: Record<
    string,
    {
      taskId?: string;
      status?: string;
      taskType?: string;
      mode?: string;
      eventTime?: string;
      updatedAt?: string;
      metadata?: Record<string, unknown>;
    }
  >;
  events: JobEvent[];
  outbox: OutboxEvent[];
}

interface FailureSummary {
  code: string;
  message: string;
  stage: string;
  retryable: string;
}

function time(value?: string | null): string {
  return value ? new Date(value).toLocaleString() : "—";
}

function scalar(value: unknown): string | null {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return String(value);
  }
  return null;
}

function firstScalar(
  record: Record<string, unknown>,
  keys: string[],
): string | null {
  for (const key of keys) {
    const value = scalar(record[key]);
    if (value !== null && value.trim()) return value;
  }
  return null;
}

function failureSummary(error: unknown): FailureSummary {
  if (typeof error === "string") {
    return {
      code: "UNSPECIFIED",
      message: error,
      stage: "—",
      retryable: "No reportado",
    };
  }
  if (!error || typeof error !== "object" || Array.isArray(error)) {
    return {
      code: "UNSPECIFIED",
      message: "Fallo registrado sin mensaje estructurado.",
      stage: "—",
      retryable: "No reportado",
    };
  }
  const record = error as Record<string, unknown>;
  return {
    code:
      firstScalar(record, [
        "code",
        "errorCode",
        "error_code",
        "name",
        "type",
      ]) ?? "UNSPECIFIED",
    message:
      firstScalar(record, ["message", "detail", "reason", "error"]) ??
      "Fallo registrado sin mensaje estructurado.",
    stage: firstScalar(record, ["stage", "phase", "step", "provider"]) ?? "—",
    retryable:
      firstScalar(record, ["retryable", "retriable", "transient"]) ??
      "No reportado",
  };
}

export default async function JobPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const result = await akp<OperatorJobResponse>(`/v1/operator/jobs/${id}`);
  const { job } = result;
  const providerEntries = Object.entries(result.providerTasks ?? {});
  const failure = job.error ? failureSummary(job.error) : null;

  return (
    <main>
      <p className="muted">
        Progreso, reintentos y tareas en servicios externos
      </p>
      <h1>Trabajo {id}</h1>
      <p>
        <span className="badge">{job.state}</span>
        {job.cancelled_at ? <span className="badge">Cancelado</span> : null}
      </p>

      <div className="grid">
        <div className="card">
          <span className="muted">Intentos</span>
          <p className="metric">
            {job.attempts} / {job.max_attempts}
          </p>
        </div>
        <div className="card">
          <span className="muted">Procesado por</span>
          <p>{job.lease_owner ?? "Nadie lo está procesando ahora"}</p>
          <small>reservado hasta {time(job.lease_expires_at)}</small>
        </div>
        <div className="card">
          <span className="muted">Última señal de actividad</span>
          <p>{time(job.heartbeat_at)}</p>
        </div>
        <div className="card">
          <span className="muted">Próximo reintento</span>
          <p>{time(job.next_attempt_at)}</p>
        </div>
      </div>

      {failure ? (
        <section className="card" role="alert" style={{ marginTop: 16 }}>
          <h2>Fallo operativo</h2>
          <div className="grid">
            <div>
              <span className="muted">Código</span>
              <p>
                <code>{failure.code}</code>
              </p>
            </div>
            <div>
              <span className="muted">Etapa</span>
              <p>{failure.stage}</p>
            </div>
            <div>
              <span className="muted">¿Se puede reintentar?</span>
              <p>{failure.retryable}</p>
            </div>
            <div>
              <span className="muted">Reintento programado</span>
              <p>{time(job.next_attempt_at)}</p>
            </div>
          </div>
          <p>
            <strong>{failure.message}</strong>
          </p>
          <p className="muted">
            Intentos consumidos: {job.attempts} de {job.max_attempts}. El estado
            y el próximo reintento vienen del registro guardado del trabajo.
          </p>
          <details>
            <summary>Ver el error técnico (JSON)</summary>
            <pre>{JSON.stringify(job.error, null, 2)}</pre>
          </details>
        </section>
      ) : null}

      <h2>Tareas en servicios externos</h2>
      {providerEntries.length ? (
        <table>
          <thead>
            <tr>
              <th>Proveedor</th>
              <th>Tarea</th>
              <th>Estado</th>
              <th>Modo</th>
              <th>Actualizado</th>
            </tr>
          </thead>
          <tbody>
            {providerEntries.map(([provider, task]) => (
              <tr key={provider}>
                <td>{provider}</td>
                <td>
                  <code>{task.taskId ?? "—"}</code>
                </td>
                <td>{task.status ?? "—"}</td>
                <td>{task.mode ?? "—"}</td>
                <td>{time(task.eventTime ?? task.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">
          Este trabajo no tiene tareas en servicios externos.
        </p>
      )}

      <h2>Historial de transiciones</h2>
      {result.events.length ? (
        <table>
          <thead>
            <tr>
              <th>Evento</th>
              <th>Estado</th>
              <th>Fecha</th>
              <th>Detalle</th>
            </tr>
          </thead>
          <tbody>
            {result.events.map((event) => (
              <tr key={String(event.id)}>
                <td>{event.event_type}</td>
                <td>{event.state}</td>
                <td>{time(event.created_at)}</td>
                <td>
                  <details>
                    <summary>Ver detalle técnico</summary>
                    <pre>{JSON.stringify(event.payload ?? {}, null, 2)}</pre>
                  </details>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">Sin eventos persistidos.</p>
      )}

      <h2>Avisos enviados a otros componentes</h2>
      {result.outbox.length ? (
        result.outbox.map((event) => (
          <article
            className="card"
            key={event.event_id}
            style={{ marginTop: 12 }}
          >
            <h3>{event.event_type}</h3>
            <p className="muted">
              {event.causation_id
                ? `Causado por ${event.causation_id}`
                : "Evento raíz"}{" "}
              · {time(event.occurred_at)}
            </p>
            {(event.deliveries ?? []).length ? (
              <table>
                <thead>
                  <tr>
                    <th>Destinatario</th>
                    <th>Estado</th>
                    <th>Intentos</th>
                    <th>Reintento y reserva</th>
                  </tr>
                </thead>
                <tbody>
                  {event.deliveries?.map((delivery, index) => (
                    <tr key={`${delivery.consumer ?? "delivery"}-${index}`}>
                      <td>{delivery.consumer ?? "—"}</td>
                      <td>{delivery.status ?? "—"}</td>
                      <td>{delivery.attempts ?? 0}</td>
                      <td>
                        reintento {time(delivery.nextAttemptAt)} · reservado
                        hasta {time(delivery.leaseExpiresAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="muted">Sin entregas registradas.</p>
            )}
          </article>
        ))
      ) : (
        <p className="muted">No hay avisos relacionados con este trabajo.</p>
      )}

      <details style={{ marginTop: 20 }}>
        <summary>Ver el estado técnico completo (JSON)</summary>
        <pre>{JSON.stringify(result, null, 2)}</pre>
      </details>
    </main>
  );
}
