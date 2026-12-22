import type { Tone } from "../app/components/ui";

/** Where a requested write to an external ticket stands. */
const STATUS: Readonly<Record<string, [string, Tone]>> = {
  PENDING_APPROVAL: ["Espera tu decisión", "attention"],
  READY: ["Aprobada, sin enviar todavía", "quiet"],
  EXECUTING: ["Enviándose", "quiet"],
  SUCCEEDED: ["Hecha", "ok"],
  SKIPPED: ["No hizo falta", "quiet"],
  CONFLICT: ["No se hizo: el ticket cambió", "attention"],
  FAILED: ["Falló", "critical"],
  DRY_RUN: ["Prueba, no se envió", "quiet"],
  DENIED: ["Denegada por la política", "quiet"],
  REJECTED: ["Rechazada por una persona", "quiet"],
};

export const ticketStatus = (code: string): [string, Tone] =>
  Object.hasOwn(STATUS, code) ? STATUS[code]! : [code, "quiet"];

const REASONS: Readonly<Record<string, string>> = {
  CLAIM_ACQUIRED: "Porque alguien reservó el trabajo",
  HANDOFF: "Porque el trabajo se traspasó",
  VERIFIED_COMPLETION: "Porque el trabajo terminó con evidencia",
  AGENT_REQUEST: "Lo pidió un agente",
};

export const ticketReason = (code: string): string =>
  Object.hasOwn(REASONS, code) ? REASONS[code]! : code;

const PROVIDERS: Readonly<Record<string, string>> = {
  jira: "Jira",
  linear: "Linear",
  github: "GitHub",
};

export const ticketProvider = (code: string): string =>
  Object.hasOwn(PROVIDERS, code) ? PROVIDERS[code]! : code;

const RESULTS: Readonly<Record<string, string>> = {
  APPROVED:
    "Aprobada. AKP volverá a leer el ticket y escribirá solo si no ha cambiado.",
  REJECTED: "Rechazada. No se escribirá nada en el ticket.",
  TICKET_WRITE_APPROVER_NOT_HUMAN:
    "No se ha decidido nada: solo puede decidir una persona.",
  TICKET_WRITE_INTENT_NOT_FOUND:
    "No se ha decidido nada: esa petición ya no existe o no puedes verla.",
  VAULT_ACCESS_DENIED:
    "No se ha decidido nada: hace falta administrar toda la base.",
  PERMISSION_DENIED: "No se ha decidido nada: tu cuenta no tiene permiso.",
};

/** The outcome of a decision; an unknown code is kept in the text. */
export const ticketResult = (code: string): { ok: boolean; text: string } => ({
  ok: code === "APPROVED" || code === "REJECTED",
  text: Object.hasOwn(RESULTS, code)
    ? RESULTS[code]!
    : `No se pudo completar (${code}).`,
});
