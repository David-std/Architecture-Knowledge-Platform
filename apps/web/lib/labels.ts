import { locale, localized, t } from "./i18n";
/** Operator wording for states and kinds the API reports as codes. */
const LABELS: Readonly<Record<string, string>> = localized(() => ({
  ACTIVE: t("Activo"),
  REVOKED: t("Revocado"),
  RELEASED: t("Liberado"),
  EXPIRED: t("Vencido"),
  OPEN: t("Abierto"),
  COMPLETED: t("Terminado"),
  CLOSED: t("Cerrado"),
  CURRENT: t("Al día"),
  CHANGED: t("Ha cambiado"),
  PENDING: t("Pendiente"),
  CHANGES_REQUESTED: t("Cambios solicitados"),
  APPROVED: t("Aprobada"),
  PUBLISHING: t("Publicándose"),
  REJECTED: t("Rechazada"),
  HUMAN: t("Persona"),
  AGENT_PROCESS: t("Agente"),
  SERVICE: t("Servicio"),
  API_TOKEN: t("Token de API"),
  PRINCIPAL_CREDENTIAL: t("Credencial de agente"),
  PRIVATE: t("Privado"),
  TEAM: t("Equipo"),
  CENTRAL: t("Central"),
  OWNER: t("responsable"),
  PARTICIPANT: t("participante"),
  SESSION_CREATED: t("Sesión creada"),
  PARTICIPANT_JOINED: t("Se unió una persona"),
  PARTICIPANT_LEFT: t("Salió una persona"),
  CLAIM_ACQUIRED: t("Trabajo reservado"),
  CLAIM_RELEASED: t("Trabajo liberado"),
  CLAIM_HANDOFF: t("Traspaso"),
  PROMOTION_REQUESTED: t("Publicación solicitada"),
  FINDING: t("Hallazgo"),
  DECISION: t("Decisión"),
  ARTIFACT: t("Artefacto"),
  QUESTION: t("Pregunta"),
  BLOCKER: t("Bloqueo"),
  CRITICAL: t("Crítica"),
  HIGH: t("Alta"),
  MEDIUM: t("Media"),
  LOW: t("Baja"),
  INFO: t("Informativa"),
  CONSISTENT: t("Al día"),
}));

/** The label of a code; an unknown code is shown as it is. */
export function codeLabel(code: string | null | undefined): string {
  if (!code) return "—";
  return Object.hasOwn(LABELS, code) ? LABELS[code]! : code;
}

const ROLES: Readonly<Record<string, string>> = localized(() => ({
  VIEWER: t("Lectura"),
  CONTRIBUTOR: t("Colaboración"),
  CURATOR: t("Curación"),
  REVIEWER: t("Revisión"),
  ARCHITECT: t("Arquitectura"),
  ADMIN: t("Administración"),
}));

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
    : `${new Intl.DateTimeFormat(locale(), {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "UTC",
      }).format(date)} UTC`;
}

/** "hace 5 min": for lists that are read again on every visit. */
export function relativeTime(value: string, now = Date.now()): string {
  const minutes = Math.round((now - new Date(value).valueOf()) / 60_000);
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 1) return t("ahora");
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h`;
  return `${Math.round(minutes / 1440)} d`;
}

/** "hace 5 min" inside a sentence, or "ahora mismo". */
export function timeAgo(value: string, now = Date.now()): string {
  const time = relativeTime(value, now);
  return time === "ahora" ? t("ahora mismo") : t`hace ${time}`;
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
      title: t("Hay pasajes parecidos, pero ninguno confirmado"),
      meaning: t(
        "Se encontraron pasajes relacionados y se muestran debajo, pero la comprobación automática no pudo demostrar que contengan la respuesta.",
      ),
      action: t(
        "Abre los pasajes, reformula la búsqueda o usa Preguntar, que redacta una respuesta solo si puede citarla.",
      ),
    };
  if (noAnswer.reason === "NO_SUPPORTED_MATCH")
    return {
      title: t("No se encontró nada sobre esto"),
      meaning: t("Ningún documento autorizado coincide con la búsqueda."),
      action: t(
        "Prueba con otras palabras o añade una fuente que trate el tema.",
      ),
    };
  return {
    title: t("Conocimiento insuficiente"),
    meaning: t("Lo encontrado no basta para respaldar una respuesta."),
    action: t("Reformula la búsqueda o añade una fuente que trate el tema."),
  };
}
