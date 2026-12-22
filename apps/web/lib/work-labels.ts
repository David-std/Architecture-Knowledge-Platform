import type { Tone } from "../app/components/ui";
import { codeLabel } from "./labels";

/** Words for the states and kinds of sessions, decisions and work items. */
export interface StateText {
  label: string;
  tone: Tone;
  /** What the state implies for the person reading it. */
  meaning: string;
}

function known<T>(table: Readonly<Record<string, T>>, code: string): T | null {
  return Object.hasOwn(table, code) ? table[code]! : null;
}

const word =
  (table: Readonly<Record<string, string>>) =>
  (code: string | null | undefined): string =>
    code ? (known(table, code) ?? codeLabel(code)) : "Sin indicar";

const DECISION: Readonly<Record<string, StateText>> = {
  DRAFT: {
    label: "En preparación",
    tone: "attention",
    meaning: "Se están reuniendo alternativas y opiniones.",
  },
  CONSULTATION: {
    label: "En consulta",
    tone: "attention",
    meaning: "Se recogen alternativas, opiniones y objeciones.",
  },
  READY_FOR_REVIEW: {
    label: "Alternativa elegida",
    tone: "attention",
    meaning: "Falta guardarla como evidencia y enviarla a revisión.",
  },
  PENDING_REVIEW: {
    label: "En revisión",
    tone: "attention",
    meaning: "Una persona tiene que aprobar la propuesta para publicarla.",
  },
  APPROVED: {
    label: "Aprobada",
    tone: "ok",
    meaning: "Está publicada como conocimiento aprobado.",
  },
  REJECTED: {
    label: "Rechazada",
    tone: "critical",
    meaning: "La revisión no la aprobó y no se publicó.",
  },
  SUPERSEDED: {
    label: "Sustituida",
    tone: "quiet",
    meaning: "Otra decisión ocupa su lugar.",
  },
  WITHDRAWN: {
    label: "Retirada",
    tone: "quiet",
    meaning: "Se retiró sin publicarse.",
  },
};

export function decisionState(status: string): StateText {
  return (
    known(DECISION, status) ?? {
      label: codeLabel(status),
      tone: "quiet",
      meaning: "",
    }
  );
}

const SESSION: Readonly<Record<string, StateText>> = {
  OPEN: { label: "Abierta", tone: "ok", meaning: "El trabajo sigue en curso." },
  BLOCKED: {
    label: "Bloqueada",
    tone: "attention",
    meaning: "El trabajo no puede avanzar por ahora.",
  },
  COMPLETED: {
    label: "Terminada",
    tone: "quiet",
    meaning: "El trabajo se dio por terminado.",
  },
  ABANDONED: {
    label: "Abandonada",
    tone: "quiet",
    meaning: "El trabajo se dejó sin terminar.",
  },
};

export function sessionState(status: string): StateText {
  return (
    known(SESSION, status) ?? {
      label: codeLabel(status),
      tone: "quiet",
      meaning: "",
    }
  );
}

const CONTEXT: Readonly<Record<string, StateText>> = {
  CURRENT: {
    label: "Al día",
    tone: "ok",
    meaning: "El conocimiento no ha cambiado desde que empezó la sesión.",
  },
  CHANGED: {
    label: "Ha cambiado",
    tone: "attention",
    meaning:
      "Mientras siga así, AKP rechaza los cambios en la sesión: reservar, registrar, traspasar o decidir.",
  },
  LEGACY_UNPINNED: {
    label: "Sin versión fijada",
    tone: "attention",
    meaning: "No consta con qué versión del conocimiento empezó la sesión.",
  },
};

export function contextState(status: string): StateText {
  return (
    known(CONTEXT, status) ?? {
      label: codeLabel(status),
      tone: "quiet",
      meaning: "",
    }
  );
}

/** What part of the knowledge changed since the session began. */
export const dimensionLabel = word({
  knowledgeGit: "documentos aprobados",
  corpus: "contenido de la base",
  lexical: "búsqueda por palabras",
  vector: "búsqueda por significado",
  graph: "relaciones",
  contextPack: "contexto preparado para agentes",
  retrievalConfiguration: "configuración de la búsqueda",
  profile: "perfil de conocimiento",
  policy: "políticas",
});

export const alternativeLabel = word({
  SUGGESTED: "Sin valorar",
  CONSIDERED: "Considerada",
  REJECTED: "Descartada",
});

export const objectionLabel = word({
  OPEN: "Abierta",
  RESOLVED: "Resuelta",
  WITHDRAWN: "Retirada",
});

export const consultationLabel = word({
  REQUESTED: "Sin responder",
  RESPONDED: "Respondida",
  DECLINED: "Declinada",
});

export const positionLabel = word({
  SUPPORT: "A favor",
  OPPOSE: "En contra",
  NEUTRAL: "Neutral",
});

export const eventLabel = word({
  WORK_CONTEXT_UPDATED: "Estado de la sesión actualizado",
  PARTICIPANT_JOINED: "Alguien se unió",
  PARTICIPANT_LEFT: "Alguien salió",
  CLAIM_HEARTBEAT: "Reserva renovada",
  HANDOFF_IMPORTED: "Traspaso recibido de otra sesión",
  DECISION_CANDIDATE: "Decisión guardada",
  NOTE: "Nota",
});

export const objectClassLabel = word({
  GOAL: "Objetivo",
  PROJECT: "Proyecto",
  WORK_ITEM: "Tarea",
  PULL_REQUEST: "Cambio de código",
  CODE_REVIEW: "Revisión de código",
  INCIDENT: "Incidente",
  CHANGE: "Cambio",
  BUILD: "Compilación",
  DEPLOYMENT: "Despliegue",
  ENVIRONMENT: "Entorno",
  TEST_RUN: "Ejecución de pruebas",
  MEETING: "Reunión",
  MESSAGE: "Mensaje",
  DOCUMENT: "Documento",
  REPOSITORY: "Repositorio",
  SERVICE: "Servicio",
  RULE: "Regla",
});

/** How an activity or a relation is known; none of these is a proof. */
export const derivationLabel = word({
  SOURCE_EXPLICIT: "Lo dice la herramienta de origen",
  HUMAN_ASSERTED: "Lo afirmó una persona",
  OBSERVED_CORRELATION: "Coinciden, sin causa probada",
  MODEL_INFERRED: "Lo dedujo un modelo",
  STATICALLY_RESOLVED: "Se ve en el código",
  RUNTIME_OBSERVED: "Se observó en ejecución",
  DYNAMICALLY_PROVEN: "Comprobado en ejecución",
  DETERMINISTIC_EXTRACTED: "Extraído del texto",
  DERIVED_SUMMARY: "Resumen derivado",
});

export const activityLabel = word({
  CREATED: "Creado",
  UPDATED: "Actualizado",
  COMMENTED: "Comentado",
  REVIEWED: "Revisado",
  APPROVED: "Aprobado",
  REJECTED: "Rechazado",
  MERGED: "Integrado",
  CLOSED: "Cerrado",
  REOPENED: "Reabierto",
  ASSIGNED: "Asignado",
  ESCALATED: "Escalado",
  DEPLOYED: "Desplegado",
  ROLLED_BACK: "Revertido",
  RESOLVED: "Resuelto",
  LINKED: "Vinculado",
  REFERENCED: "Mencionado",
  CAUSED: "Causó",
});

export const relationLabel = word({
  DEPENDS_ON: "Depende de",
  CODE_REPOSITORY: "Repositorio de código",
  INCIDENT: "Incidente",
  RULE: "Regla",
});

export const sourceAuthorityLabel = word({
  SYSTEM_OF_RECORD: "Es el registro oficial",
  REFERENCE: "Referencia",
  MIRRORED_PROJECTION: "Copia de la herramienta de origen",
});

export const providerHealthLabel = word({
  AVAILABLE: "Funciona",
  HEALTHY: "Funciona",
  READY: "Funciona",
  DEGRADED: "Con fallos",
  STALE: "Sin datos recientes",
  UNAVAILABLE: "No responde",
  UNKNOWN: "Sin comprobar",
  DISABLED: "Desactivada",
});

const REVIEW: Readonly<Record<string, StateText>> = {
  PENDING: {
    label: "Pendiente",
    tone: "attention",
    meaning: "Espera la decisión de una persona.",
  },
  CHANGES_REQUESTED: {
    label: "Cambios solicitados",
    tone: "attention",
    meaning: "Espera a que su autor la corrija.",
  },
  APPROVED: {
    label: "Aprobada",
    tone: "ok",
    meaning: "Está publicada como conocimiento aprobado.",
  },
  REJECTED: {
    label: "Rechazada",
    tone: "critical",
    meaning: "Se cerró sin publicar nada.",
  },
  PUBLISHING: {
    label: "Publicándose",
    tone: "attention",
    meaning: "La publicación está en curso.",
  },
  ROLLING_BACK: {
    label: "Deshaciéndose",
    tone: "attention",
    meaning: "Se están retirando sus cambios.",
  },
  ROLLED_BACK: {
    label: "Publicación deshecha",
    tone: "quiet",
    meaning: "Se publicó y después se retiraron sus cambios.",
  },
  PUBLICATION_RECOVERY_REQUIRED: {
    label: "Necesita recuperación",
    tone: "critical",
    meaning:
      "La publicación falló a medias y quien administra el servidor tiene que revisarla.",
  },
  ROLLBACK_RECOVERY_REQUIRED: {
    label: "Necesita recuperación",
    tone: "critical",
    meaning:
      "Deshacer la publicación falló a medias y quien administra el servidor tiene que revisarlo.",
  },
};

export function reviewState(status: string): StateText {
  return (
    known(REVIEW, status) ?? {
      label: codeLabel(status),
      tone: "quiet",
      meaning: "",
    }
  );
}

/** "1 pregunta" or "2 preguntas". */
export function quantity(total: number, one: string, many: string): string {
  return `${total} ${total === 1 ? one : many}`;
}

/** "a, b y c", without repeating the comma before the last one. */
export function sentenceList(items: readonly string[]): string {
  if (items.length < 2) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} y ${items.at(-1)}`;
}

/** A length of time in the largest unit that keeps it readable. */
export function durationLabel(seconds: number): string {
  if (seconds < 60) return "menos de un minuto";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return quantity(minutes, "minuto", "minutos");
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return quantity(hours, "hora", "horas");
  return `${Math.floor(hours / 24)} días`;
}
