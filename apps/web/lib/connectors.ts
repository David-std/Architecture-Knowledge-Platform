import type { Tone } from "../app/components/ui";

/** The connector figures the state is worked out from. */
export interface ConnectorState {
  state: string;
  source_system: string;
  descriptor: { freshnessSlaSeconds?: number };
  last_event_at?: string | null;
  connector_mode?: string;
  provider_health?: string | null;
  provider_last_error_code?: string | null;
  pending_events: number;
  gap_events: number;
  retry_events: number;
  rejected_events: number;
  last_error_code?: string | null;
  uncertain_acl_objects: number;
  withheld_objects?: number;
}

export interface ConnectorProblem {
  what: string;
  means: string;
  next: string;
}

const ERRORS: Readonly<Record<string, string>> = {
  PROVIDER_TIMEOUT: "la herramienta externa tardó demasiado en responder",
  PROVIDER_UNAVAILABLE: "la herramienta externa no responde",
  PROVIDER_CREDENTIAL_UNAVAILABLE:
    "el servidor no tiene la credencial de la herramienta externa",
  PROVIDER_EVENTS_UNAPPLIED: "quedan cambios leídos sin aplicar",
};

const reason = (code: string | null | undefined) =>
  code && Object.hasOwn(ERRORS, code)
    ? ERRORS[code]!
    : "el motivo solo consta como código, en el detalle técnico";

const count = (total: number, one: string, many: string) =>
  `${total} ${total === 1 ? one : many}`;

/** Whether a connector is up to date and, if not, what that means and why. */
export function connectorState(
  connector: ConnectorState,
  now: Date = new Date(),
): {
  label: string;
  tone: Tone;
  summary: string;
  problems: ConnectorProblem[];
} {
  const source = connector.source_system;
  if (connector.state !== "ACTIVE")
    return {
      label: "Desactivado",
      tone: "quiet",
      summary: `No recibe cambios de ${source}. Lo que ya trajo puede estar anticuado.`,
      problems: [],
    };

  const pending = Number(connector.pending_events);
  const blocked = Number(connector.gap_events);
  const rejected = Number(connector.rejected_events);
  const hidden = Number(connector.uncertain_acl_objects);
  const withheld = Number(connector.withheld_objects ?? 0);
  const problems: ConnectorProblem[] = [];

  if (rejected)
    problems.push({
      what: `${count(rejected, "cambio descartado", "cambios descartados")} tras agotar los reintentos: ${reason(connector.last_error_code)}.`,
      means: "Esa información no va a llegar sola.",
      next: `Corrige la causa y vuelve a enviar el cambio desde ${source}.`,
    });
  if (pending && connector.last_error_code && !rejected)
    problems.push({
      what: `${count(pending, "cambio", "cambios")} sin aplicar: ${reason(connector.last_error_code)}.`,
      means: `Lo que consultas aquí puede no incluir lo último de ${source}.`,
      next: connector.retry_events
        ? `No tienes que hacer nada todavía: AKP lo reintentará solo. Si sigue igual, comprueba que ${source} responde.`
        : `Comprueba que ${source} responde.`,
    });
  else if (pending && blocked === pending)
    problems.push({
      what: `${count(pending, "cambio espera", "cambios esperan")} a otro anterior que no ha llegado.`,
      means: `Se aplican en orden, así que lo último de ${source} no aparece todavía.`,
      next: `Vuelve a enviar desde ${source} el cambio que falta.`,
    });
  else if (pending)
    problems.push({
      what: `${count(pending, "cambio recibido", "cambios recibidos")} sin aplicar todavía.`,
      means: `Lo que consultas aquí puede no incluir lo último de ${source}.`,
      next: "Vuelve a mirar dentro de unos minutos.",
    });
  if (
    connector.connector_mode === "PROVIDER_PULL" &&
    (connector.provider_last_error_code ||
      !["AVAILABLE", null, undefined].includes(connector.provider_health))
  )
    problems.push({
      what: `La última lectura de ${source} no terminó bien: ${reason(connector.provider_last_error_code)}.`,
      means: "Puede haber cambios que todavía no se han leído.",
      next: "Quien opera el servidor debe comprobar la conexión y la credencial.",
    });
  if (hidden)
    problems.push({
      what: `${count(hidden, "elemento oculto", "elementos ocultos")} porque no se conocen sus permisos.`,
      means:
        "Nadie los encuentra al buscar, para no mostrarlos a quien no debe.",
      next: `Revisa en ${source} quién puede verlos.`,
    });
  if (withheld)
    problems.push({
      what: `${count(withheld, "elemento retirado", "elementos retirados")} de la vista porque ${source} ya no los devuelve.`,
      means: "No aparecen al buscar mientras no vuelvan a ser visibles allí.",
      next: `Si deberían verse, revisa el acceso de la conexión en ${source}.`,
    });
  const sla = connector.descriptor.freshnessSlaSeconds;
  const last = connector.last_event_at
    ? new Date(connector.last_event_at).valueOf()
    : null;
  if (sla && last && now.valueOf() - last > sla * 1000)
    problems.push({
      what: "Lleva más tiempo sin novedades que el plazo que declara.",
      means: `Lo que consultas aquí puede no incluir lo último de ${source}.`,
      next: `Comprueba si ${source} ha tenido cambios desde entonces.`,
    });

  if (problems.length)
    return {
      label: rejected ? "Ha perdido cambios" : "No está al día",
      tone: rejected ? "critical" : "attention",
      summary: problems[0]!.what,
      problems,
    };
  return last
    ? {
        label: "Al día",
        tone: "ok",
        summary: `Todo lo recibido de ${source} está aplicado.`,
        problems,
      }
    : {
        label: "Sin datos todavía",
        tone: "quiet",
        summary: `Está activo, pero aún no ha recibido nada de ${source}.`,
        problems,
      };
}

/** When a failed change is tried again, as far as this page can know. */
export const retryText = (connector: ConnectorState): string | null =>
  Number(connector.retry_events)
    ? "Programado. Esta página no recibe la hora exacta."
    : null;
