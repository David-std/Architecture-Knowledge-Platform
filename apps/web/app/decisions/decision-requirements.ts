import type { DecisionReadiness } from "./decision-readiness";

export interface Requirement {
  met: boolean;
  text: string;
}

/** What has to happen before the responsible person can choose. */
export function selectionRequirements(
  readiness: DecisionReadiness,
): Requirement[] {
  const { consideredAlternatives, respondedConsultations, openObjections } =
    readiness;
  return [
    {
      met: consideredAlternatives >= 2,
      text: `Dos alternativas consideradas (hay ${consideredAlternatives})`,
    },
    {
      met: respondedConsultations >= 1,
      text: `Una consulta independiente respondida (hay ${respondedConsultations})`,
    },
    {
      met: openObjections === 0,
      text: openObjections
        ? `Ninguna objeción abierta (hay ${openObjections})`
        : "Ninguna objeción abierta",
    },
  ];
}

/** The next step of a decision, from its state and what it still lacks. */
export function nextStep(
  status: string,
  readiness: DecisionReadiness,
  capturedEventId: string | null,
): string {
  if (readiness.editable) {
    if (readiness.selectionReady)
      return "La persona responsable ya puede elegir una alternativa.";
    if (readiness.consideredAlternatives < 2)
      return "Añadir alternativas y que la persona responsable considere al menos dos.";
    if (readiness.respondedConsultations < 1)
      return "Pedir opinión a otra persona y esperar su respuesta.";
    return "Resolver las objeciones abiertas.";
  }
  if (status === "READY_FOR_REVIEW")
    return capturedEventId
      ? "Enviarla a revisión."
      : "Guardarla como evidencia de la sesión.";
  if (status === "PENDING_REVIEW")
    return "Esperar a que una persona la apruebe en su revisión.";
  return "";
}
