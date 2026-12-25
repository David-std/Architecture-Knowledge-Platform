import { localized, t } from "./i18n";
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

const ERRORS: Readonly<Record<string, string>> = localized(() => ({
  PROVIDER_TIMEOUT: t("la herramienta externa tardó demasiado en responder"),
  PROVIDER_UNAVAILABLE: t("la herramienta externa no responde"),
  PROVIDER_CREDENTIAL_UNAVAILABLE: t(
    "el servidor no tiene la credencial de la herramienta externa",
  ),
  PROVIDER_EVENTS_UNAPPLIED: t("quedan cambios leídos sin aplicar"),
}));

const reason = (code: string | null | undefined) =>
  code && Object.hasOwn(ERRORS, code)
    ? ERRORS[code]!
    : t("el motivo solo consta como código, en el detalle técnico");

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
      label: t("Desactivado"),
      tone: "quiet",
      summary: t`No recibe cambios de ${source}. Lo que ya trajo puede estar anticuado.`,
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
      what: t`${count(rejected, t("cambio descartado"), t("cambios descartados"))} tras agotar los reintentos: ${reason(connector.last_error_code)}.`,
      means: t("Esa información no va a llegar sola."),
      next: t`Corrige la causa y vuelve a enviar el cambio desde ${source}.`,
    });
  if (pending && connector.last_error_code && !rejected)
    problems.push({
      what: t`${count(pending, t("cambio"), t("cambios"))} sin aplicar: ${reason(connector.last_error_code)}.`,
      means: t`Lo que consultas aquí puede no incluir lo último de ${source}.`,
      next: connector.retry_events
        ? t`No tienes que hacer nada todavía: AKP lo reintentará solo. Si sigue igual, comprueba que ${source} responde.`
        : t`Comprueba que ${source} responde.`,
    });
  else if (pending && blocked === pending)
    problems.push({
      what: t`${count(pending, t("cambio espera"), t("cambios esperan"))} a otro anterior que no ha llegado.`,
      means: t`Se aplican en orden, así que lo último de ${source} no aparece todavía.`,
      next: t`Vuelve a enviar desde ${source} el cambio que falta.`,
    });
  else if (pending)
    problems.push({
      what: t`${count(pending, t("cambio recibido"), t("cambios recibidos"))} sin aplicar todavía.`,
      means: t`Lo que consultas aquí puede no incluir lo último de ${source}.`,
      next: t("Vuelve a mirar dentro de unos minutos."),
    });
  if (
    connector.connector_mode === "PROVIDER_PULL" &&
    (connector.provider_last_error_code ||
      !["AVAILABLE", null, undefined].includes(connector.provider_health))
  )
    problems.push({
      what: t`La última lectura de ${source} no terminó bien: ${reason(connector.provider_last_error_code)}.`,
      means: t("Puede haber cambios que todavía no se han leído."),
      next: t(
        "Quien opera el servidor debe comprobar la conexión y la credencial.",
      ),
    });
  if (hidden)
    problems.push({
      what: t`${count(hidden, t("elemento oculto"), t("elementos ocultos"))} porque no se conocen sus permisos.`,
      means: t(
        "Nadie los encuentra al buscar, para no mostrarlos a quien no debe.",
      ),
      next: t`Revisa en ${source} quién puede verlos.`,
    });
  if (withheld)
    problems.push({
      what: t`${count(withheld, t("elemento retirado"), t("elementos retirados"))} de la vista porque ${source} ya no los devuelve.`,
      means: t(
        "No aparecen al buscar mientras no vuelvan a ser visibles allí.",
      ),
      next: t`Si deberían verse, revisa el acceso de la conexión en ${source}.`,
    });
  const sla = connector.descriptor.freshnessSlaSeconds;
  const last = connector.last_event_at
    ? new Date(connector.last_event_at).valueOf()
    : null;
  if (sla && last && now.valueOf() - last > sla * 1000)
    problems.push({
      what: t("Lleva más tiempo sin novedades que el plazo que declara."),
      means: t`Lo que consultas aquí puede no incluir lo último de ${source}.`,
      next: t`Comprueba si ${source} ha tenido cambios desde entonces.`,
    });

  if (problems.length)
    return {
      label: rejected ? t("Ha perdido cambios") : t("No está al día"),
      tone: rejected ? "critical" : "attention",
      summary: problems[0]!.what,
      problems,
    };
  return last
    ? {
        label: t("Al día"),
        tone: "ok",
        summary: t`Todo lo recibido de ${source} está aplicado.`,
        problems,
      }
    : {
        label: t("Sin datos todavía"),
        tone: "quiet",
        summary: t`Está activo, pero aún no ha recibido nada de ${source}.`,
        problems,
      };
}

/** When a failed change is tried again, as far as this page can know. */
export const retryText = (connector: ConnectorState): string | null =>
  Number(connector.retry_events) ? t("Programado, sin hora conocida") : null;
