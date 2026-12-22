/** Operator wording for states and kinds the API reports as codes. */
const LABELS: Readonly<Record<string, string>> = {
  ACTIVE: "Activo",
  REVOKED: "Revocado",
  RELEASED: "Liberado",
  EXPIRED: "Vencido",
  OPEN: "Abierto",
  COMPLETED: "Terminado",
  CLOSED: "Cerrado",
  CURRENT: "Al día",
  CHANGED: "Ha cambiado",
  PENDING: "Pendiente",
  CHANGES_REQUESTED: "Cambios solicitados",
  APPROVED: "Aprobada",
  REJECTED: "Rechazada",
  HUMAN: "Persona",
  AGENT_PROCESS: "Agente",
  SERVICE: "Servicio",
  API_TOKEN: "Token de API",
  PRINCIPAL_CREDENTIAL: "Credencial de agente",
  PRIVATE: "Privado",
  TEAM: "Equipo",
  CENTRAL: "Central",
  OWNER: "responsable",
  PARTICIPANT: "participante",
  SESSION_CREATED: "Sesión creada",
  PARTICIPANT_JOINED: "Se unió una persona",
  PARTICIPANT_LEFT: "Salió una persona",
  CLAIM_ACQUIRED: "Trabajo reservado",
  CLAIM_RELEASED: "Trabajo liberado",
  CLAIM_HANDOFF: "Traspaso",
  PROMOTION_REQUESTED: "Publicación solicitada",
  FINDING: "Hallazgo",
  DECISION: "Decisión",
  ARTIFACT: "Artefacto",
  QUESTION: "Pregunta",
  BLOCKER: "Bloqueo",
  CRITICAL: "Crítica",
  HIGH: "Alta",
  MEDIUM: "Media",
  LOW: "Baja",
  INFO: "Informativa",
  CONSISTENT: "Al día",
};

/** The label of a code; an unknown code is shown as it is. */
export function codeLabel(code: string | null | undefined): string {
  if (!code) return "—";
  return Object.hasOwn(LABELS, code) ? LABELS[code]! : code;
}

const ROLES: Readonly<Record<string, string>> = {
  VIEWER: "Lectura",
  CONTRIBUTOR: "Colaboración",
  CURATOR: "Curación",
  REVIEWER: "Revisión",
  ARCHITECT: "Arquitectura",
  ADMIN: "Administración",
};

/** The name of a role; its permissions are decided by the API, not here. */
export function roleLabel(role: string): string {
  return Object.hasOwn(ROLES, role) ? ROLES[role]! : role;
}

/** A date and time in Spanish, in UTC so server and browser agree. */
export function dateTimeLabel(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? value
    : `${new Intl.DateTimeFormat("es", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "UTC",
      }).format(date)} UTC`;
}

/** "hace 5 min": for lists that are read again on every visit. */
export function relativeTime(value: string, now = Date.now()): string {
  const minutes = Math.round((now - new Date(value).valueOf()) / 60_000);
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 1) return "ahora";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h`;
  return `${Math.round(minutes / 1440)} d`;
}

/** "hace 5 min" inside a sentence, or "ahora mismo". */
export function timeAgo(value: string, now = Date.now()): string {
  const time = relativeTime(value, now);
  return time === "ahora" ? "ahora mismo" : `hace ${time}`;
}

type NoAnswer = { reason: string };

/** What an abstention means and what to do next, by its reason code. */
export function noAnswerText(noAnswer: NoAnswer): {
  title: string;
  meaning: string;
  action: string;
} {
  if (noAnswer.reason === "INSUFFICIENT_SUPPORT")
    return {
      title: "Hay pasajes parecidos, pero ninguno confirmado",
      meaning:
        "Se encontraron pasajes relacionados y se muestran debajo, pero la comprobación automática no pudo demostrar que contengan la respuesta.",
      action:
        "Abre los pasajes, reformula la búsqueda o usa Preguntar, que redacta una respuesta solo si puede citarla.",
    };
  if (noAnswer.reason === "NO_SUPPORTED_MATCH")
    return {
      title: "No se encontró nada sobre esto",
      meaning: "Ningún documento autorizado coincide con la búsqueda.",
      action: "Prueba con otras palabras o añade una fuente que trate el tema.",
    };
  return {
    title: "Conocimiento insuficiente",
    meaning: "Lo encontrado no basta para respaldar una respuesta.",
    action: "Reformula la búsqueda o añade una fuente que trate el tema.",
  };
}
