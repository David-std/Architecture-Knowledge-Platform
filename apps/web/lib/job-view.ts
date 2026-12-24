import { localized, t } from "./i18n";
import { waitsForPerson } from "./job-state";
import { dateText } from "./knowledge-words";

/** What the processing pages say about a job beyond its stage. */
export interface JobTimes {
  state: string;
  heartbeat_at?: unknown;
  updated_at?: unknown;
  next_attempt_at?: unknown;
  cancelled_at?: unknown;
}

const FINISHED = new Set([
  "INDEXED",
  "EVALUATED",
  "COMPLETED",
  "NO_MATERIAL",
  "CANCELLED",
  "FAILED",
  "QUARANTINED",
]);

export const isFinished = (job: JobTimes): boolean =>
  FINISHED.has(job.state) || Boolean(dateText(job.cancelled_at));

/** The latest moment the job is known to have been active. */
export function lastSignal(job: JobTimes): string | null {
  const times = [dateText(job.heartbeat_at), dateText(job.updated_at)].filter(
    (value): value is string => value !== null,
  );
  return times.length
    ? times.reduce((a, b) => (new Date(a) >= new Date(b) ? a : b))
    : null;
}

/**
 * When the job will be tried again. The stored time also exists on jobs that
 * will not be retried and starts as the creation time, so it only counts for
 * a job in progress and when it is later than its last signal.
 */
export function nextRetry(job: JobTimes): string | null {
  if (isFinished(job) || waitsForPerson(job.state)) return null;
  const next = dateText(job.next_attempt_at);
  const last = lastSignal(job);
  return next && (!last || new Date(next) > new Date(last)) ? next : null;
}

/** Jobs that whoever adds sources can put back in the queue. */
export const mayRetry = (state: string, cancelled = false): boolean =>
  cancelled || state === "FAILED" || state === "CANCELLED";

/** What happens now and what the person can do. */
export function jobNextStep(state: string, cancelled = false): string {
  if (cancelled || state === "CANCELLED")
    return t("Se canceló. Reinténtalo si aún hace falta.");
  if (waitsForPerson(state))
    return t(
      "Hay una propuesta preparada. No está atascado: espera a que alguien la apruebe o la rechace.",
    );
  if (state === "FAILED")
    return t(
      "Se agotaron los intentos. Reinténtalo: el archivo sigue guardado.",
    );
  if (state === "QUARANTINED")
    return t(
      "Se apartó y no se usará. Pide a quien administra el servidor que lo compruebe.",
    );
  if (state === "NO_MATERIAL")
    return t("No había nada nuevo que proponer. No tienes que hacer nada.");
  if (["INDEXED", "EVALUATED", "COMPLETED"].includes(state))
    return t("Terminó. No tienes que hacer nada.");
  return t("Avanza solo. No tienes que hacer nada.");
}

const EVENTS: Readonly<Record<string, string>> = localized(() => ({
  SUBMITTED: t("Se recibió el documento"),
  PROVIDER_TASK_STARTED: t("Empezó la lectura del contenido"),
  PROVIDER_TASK_SUCCEEDED: t("Se leyó el contenido"),
  PROVIDER_TASK_FAILED: t("No se pudo leer el contenido"),
  FAILURE: t("Falló un intento"),
  VISUAL_PAGES_FAILED: t("No se pudieron preparar las imágenes de página"),
}));
const REACHED: Readonly<Record<string, string>> = localized(() => ({
  HASHED: t("Se calculó la huella del archivo"),
  STORED: t("Se guardó el original"),
  NORMALIZING: t("Pasó a leer el documento"),
  ANALYZING: t("Pasó a analizar el contenido"),
  PLANNED: t("Se preparó un plan de cambios"),
  DRAFTED: t("Se redactó la propuesta"),
  VALIDATING: t("Se comprobó la propuesta"),
  REVIEW_REQUIRED: t("La propuesta quedó lista para revisar"),
  AUTO_APPROVED: t("La política aprobó la propuesta"),
  MERGED: t("Se publicó"),
  INDEXED: t("Ya se puede buscar"),
  EVALUATED: t("Se evaluó el resultado"),
  COMPLETED: t("Terminó"),
  NO_MATERIAL: t("No había contenido nuevo"),
  CANCELLED: t("Se canceló"),
  FAILED: t("Se agotaron los intentos"),
  QUARANTINED: t("Se apartó por seguridad"),
}));

/** One step of the job's history in words; an unknown one keeps its code. */
export function jobEventLabel(eventType: string, state: string): string {
  if (Object.hasOwn(EVENTS, eventType)) return EVENTS[eventType]!;
  if (eventType === "STATE_TRANSITION" && Object.hasOwn(REACHED, state))
    return REACHED[state]!;
  return eventType === "STATE_TRANSITION" ? state : eventType;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
const text = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/** The title the document was added with, as the job's own events say it. */
export function jobTitle(
  outbox: ReadonlyArray<{ event_type: string; payload?: unknown }>,
): string | null {
  for (const event of outbox)
    if (event.event_type === "SourceRegistered") {
      const title = text(record(event.payload).title);
      if (title) return title;
    }
  return null;
}

export interface JobFailure {
  message: string | null;
  code: string | null;
  stage: string | null;
  retryable: string | null;
}

/** The recorded problem of a job, without assuming the shape of its error. */
export function jobFailure(error: unknown): JobFailure | null {
  if (!error) return null;
  if (typeof error === "string")
    return { message: error, code: null, stage: null, retryable: null };
  const fields = record(error);
  const first = (...names: string[]) => {
    for (const name of names) {
      const value = fields[name];
      if (["string", "number", "boolean"].includes(typeof value)) {
        const words = String(value).trim();
        if (words) return words;
      }
    }
    return null;
  };
  return {
    message: first("message", "detail", "reason", "error"),
    code: first("code", "errorCode", "error_code", "name", "type"),
    stage: first("stage", "phase", "step", "provider"),
    retryable: first("retryable", "retriable", "transient"),
  };
}
