import { localized, t } from "./i18n";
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
    code ? (known(table, code) ?? codeLabel(code)) : t("Sin indicar");

const DECISION: Readonly<Record<string, StateText>> = localized(() => ({
  DRAFT: {
    label: t("En preparación"),
    tone: "attention",
    meaning: t("Se están reuniendo alternativas y opiniones."),
  },
  CONSULTATION: {
    label: t("En consulta"),
    tone: "attention",
    meaning: t("Se recogen alternativas, opiniones y objeciones."),
  },
  READY_FOR_REVIEW: {
    label: t("Alternativa elegida"),
    tone: "attention",
    meaning: t("Falta guardarla como evidencia y enviarla a revisión."),
  },
  PENDING_REVIEW: {
    label: t("En revisión"),
    tone: "attention",
    meaning: t("Una persona tiene que aprobar la propuesta para publicarla."),
  },
  APPROVED: {
    label: t("Aprobada"),
    tone: "ok",
    meaning: t("Está publicada como conocimiento aprobado."),
  },
  REJECTED: {
    label: t("Rechazada"),
    tone: "critical",
    meaning: t("La revisión no la aprobó y no se publicó."),
  },
  SUPERSEDED: {
    label: t("Sustituida"),
    tone: "quiet",
    meaning: t("Otra decisión ocupa su lugar."),
  },
  WITHDRAWN: {
    label: t("Retirada"),
    tone: "quiet",
    meaning: t("Se retiró sin publicarse."),
  },
}));

export function decisionState(status: string): StateText {
  return (
    known(DECISION, status) ?? {
      label: codeLabel(status),
      tone: "quiet",
      meaning: "",
    }
  );
}

const SESSION: Readonly<Record<string, StateText>> = localized(() => ({
  OPEN: {
    label: t("Abierta"),
    tone: "ok",
    meaning: t("El trabajo sigue en curso."),
  },
  BLOCKED: {
    label: t("Bloqueada"),
    tone: "attention",
    meaning: t("El trabajo no puede avanzar por ahora."),
  },
  COMPLETED: {
    label: t("Terminada"),
    tone: "quiet",
    meaning: t("El trabajo se dio por terminado."),
  },
  ABANDONED: {
    label: t("Abandonada"),
    tone: "quiet",
    meaning: t("El trabajo se dejó sin terminar."),
  },
}));

export function sessionState(status: string): StateText {
  return (
    known(SESSION, status) ?? {
      label: codeLabel(status),
      tone: "quiet",
      meaning: "",
    }
  );
}

const CONTEXT: Readonly<Record<string, StateText>> = localized(() => ({
  CURRENT: {
    label: t("Al día"),
    tone: "ok",
    meaning: t("El conocimiento no ha cambiado desde que empezó la sesión."),
  },
  CHANGED: {
    label: t("Ha cambiado"),
    tone: "attention",
    meaning: t(
      "Mientras siga así, AKP rechaza los cambios en la sesión: reservar, registrar, traspasar o decidir.",
    ),
  },
  LEGACY_UNPINNED: {
    label: t("Sin versión fijada"),
    tone: "attention",
    meaning: t("No consta con qué versión del conocimiento empezó la sesión."),
  },
}));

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
export const dimensionLabel = localized(() =>
  word({
    knowledgeGit: t("documentos aprobados"),
    corpus: t("contenido de la base"),
    lexical: t("búsqueda por palabras"),
    vector: t("búsqueda por significado"),
    graph: t("relaciones"),
    contextPack: t("contexto preparado para agentes"),
    retrievalConfiguration: t("configuración de la búsqueda"),
    profile: t("perfil de conocimiento"),
    policy: t("políticas"),
  }),
);

export const alternativeLabel = localized(() =>
  word({
    SUGGESTED: t("Sin valorar"),
    CONSIDERED: t("Considerada"),
    REJECTED: t("Descartada"),
  }),
);

export const objectionLabel = localized(() =>
  word({
    OPEN: t("Abierta"),
    RESOLVED: t("Resuelta"),
    WITHDRAWN: t("Retirada"),
  }),
);

export const consultationLabel = localized(() =>
  word({
    REQUESTED: t("Sin responder"),
    RESPONDED: t("Respondida"),
    DECLINED: t("Declinada"),
  }),
);

export const positionLabel = localized(() =>
  word({
    SUPPORT: t("A favor"),
    OPPOSE: t("En contra"),
    NEUTRAL: t("Neutral"),
  }),
);

export const eventLabel = localized(() =>
  word({
    WORK_CONTEXT_UPDATED: t("Estado de la sesión actualizado"),
    PARTICIPANT_JOINED: t("Alguien se unió"),
    PARTICIPANT_LEFT: t("Alguien salió"),
    CLAIM_HEARTBEAT: t("Reserva renovada"),
    HANDOFF_IMPORTED: t("Traspaso recibido de otra sesión"),
    DECISION_CANDIDATE: t("Decisión guardada"),
    NOTE: t("Nota"),
  }),
);

export const objectClassLabel = localized(() =>
  word({
    GOAL: t("Objetivo"),
    PROJECT: t("Proyecto"),
    WORK_ITEM: t("Tarea"),
    PULL_REQUEST: t("Cambio de código"),
    CODE_REVIEW: t("Revisión de código"),
    INCIDENT: t("Incidente"),
    CHANGE: t("Cambio"),
    BUILD: t("Compilación"),
    DEPLOYMENT: t("Despliegue"),
    ENVIRONMENT: t("Entorno"),
    TEST_RUN: t("Ejecución de pruebas"),
    MEETING: t("Reunión"),
    MESSAGE: t("Mensaje"),
    DOCUMENT: t("Documento"),
    REPOSITORY: t("Repositorio"),
    SERVICE: t("Servicio"),
    RULE: t("Regla"),
  }),
);

/** How an activity or a relation is known; none of these is a proof. */
export const derivationLabel = localized(() =>
  word({
    SOURCE_EXPLICIT: t("Lo dice la herramienta de origen"),
    HUMAN_ASSERTED: t("Lo afirmó una persona"),
    OBSERVED_CORRELATION: t("Coinciden, sin causa probada"),
    MODEL_INFERRED: t("Lo dedujo un modelo"),
    STATICALLY_RESOLVED: t("Se ve en el código"),
    RUNTIME_OBSERVED: t("Se observó en ejecución"),
    DYNAMICALLY_PROVEN: t("Comprobado en ejecución"),
    DETERMINISTIC_EXTRACTED: t("Extraído del texto"),
    DERIVED_SUMMARY: t("Resumen derivado"),
  }),
);

export const activityLabel = localized(() =>
  word({
    CREATED: t("Creado"),
    UPDATED: t("Actualizado"),
    COMMENTED: t("Comentado"),
    REVIEWED: t("Revisado"),
    APPROVED: t("Aprobado"),
    REJECTED: t("Rechazado"),
    MERGED: t("Integrado"),
    CLOSED: t("Cerrado"),
    REOPENED: t("Reabierto"),
    ASSIGNED: t("Asignado"),
    ESCALATED: t("Escalado"),
    DEPLOYED: t("Desplegado"),
    ROLLED_BACK: t("Revertido"),
    RESOLVED: t("Resuelto"),
    LINKED: t("Vinculado"),
    REFERENCED: t("Mencionado"),
    CAUSED: t("Causó"),
  }),
);

export const relationLabel = localized(() =>
  word({
    DEPENDS_ON: t("Depende de"),
    CODE_REPOSITORY: t("Repositorio de código"),
    INCIDENT: t("Incidente"),
    RULE: t("Regla"),
  }),
);

export const sourceAuthorityLabel = localized(() =>
  word({
    SYSTEM_OF_RECORD: t("Es el registro oficial"),
    REFERENCE: t("Referencia"),
    MIRRORED_PROJECTION: t("Copia de la herramienta de origen"),
  }),
);

export const providerHealthLabel = localized(() =>
  word({
    AVAILABLE: t("Funciona"),
    HEALTHY: t("Funciona"),
    READY: t("Funciona"),
    DEGRADED: t("Con fallos"),
    STALE: t("Sin datos recientes"),
    UNAVAILABLE: t("No responde"),
    UNKNOWN: t("Sin comprobar"),
    DISABLED: t("Desactivada"),
  }),
);

const REVIEW: Readonly<Record<string, StateText>> = localized(() => ({
  PENDING: {
    label: t("Pendiente"),
    tone: "attention",
    meaning: t("Espera la decisión de una persona."),
  },
  CHANGES_REQUESTED: {
    label: t("Cambios solicitados"),
    tone: "attention",
    meaning: t("Espera a que su autor la corrija."),
  },
  APPROVED: {
    label: t("Aprobada"),
    tone: "ok",
    meaning: t("Está publicada como conocimiento aprobado."),
  },
  REJECTED: {
    label: t("Rechazada"),
    tone: "critical",
    meaning: t("Se cerró sin publicar nada."),
  },
  PUBLISHING: {
    label: t("Publicándose"),
    tone: "attention",
    meaning: t("La publicación está en curso."),
  },
  ROLLING_BACK: {
    label: t("Deshaciéndose"),
    tone: "attention",
    meaning: t("Se están retirando sus cambios."),
  },
  ROLLED_BACK: {
    label: t("Publicación deshecha"),
    tone: "quiet",
    meaning: t("Se publicó y después se retiraron sus cambios."),
  },
  PUBLICATION_RECOVERY_REQUIRED: {
    label: t("Necesita recuperación"),
    tone: "critical",
    meaning: t(
      "La publicación falló a medias y quien administra el servidor tiene que revisarla.",
    ),
  },
  ROLLBACK_RECOVERY_REQUIRED: {
    label: t("Necesita recuperación"),
    tone: "critical",
    meaning: t(
      "Deshacer la publicación falló a medias y quien administra el servidor tiene que revisarlo.",
    ),
  },
}));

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
  return t`${items.slice(0, -1).join(", ")} y ${items.at(-1)}`;
}

/** A length of time in the largest unit that keeps it readable. */
export function durationLabel(seconds: number): string {
  if (seconds < 60) return t("menos de un minuto");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return quantity(minutes, t("minuto"), t("minutos"));
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return quantity(hours, t("hora"), t("horas"));
  return t`${Math.floor(hours / 24)} días`;
}
