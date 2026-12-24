import { localized, t } from "./i18n";
import type { Tone } from "../app/components/ui";

/** Where a requested write to an external ticket stands. */
const STATUS: Readonly<Record<string, [string, Tone]>> = localized(() => ({
  PENDING_APPROVAL: [t("Espera tu decisión"), "attention"],
  READY: [t("Aprobada, sin enviar todavía"), "quiet"],
  EXECUTING: [t("Enviándose"), "quiet"],
  SUCCEEDED: [t("Hecha"), "ok"],
  SKIPPED: [t("No hizo falta"), "quiet"],
  CONFLICT: [t("No se hizo: el ticket cambió"), "attention"],
  FAILED: [t("Falló"), "critical"],
  DRY_RUN: [t("Prueba, no se envió"), "quiet"],
  DENIED: [t("Denegada por la política"), "quiet"],
  REJECTED: [t("Rechazada por una persona"), "quiet"],
}));

export const ticketStatus = (code: string): [string, Tone] =>
  Object.hasOwn(STATUS, code) ? STATUS[code]! : [code, "quiet"];

const REASONS: Readonly<Record<string, string>> = localized(() => ({
  CLAIM_ACQUIRED: t("Porque alguien reservó el trabajo"),
  HANDOFF: t("Porque el trabajo se traspasó"),
  VERIFIED_COMPLETION: t("Porque el trabajo terminó con evidencia"),
  AGENT_REQUEST: t("Lo pidió un agente"),
}));

export const ticketReason = (code: string): string =>
  Object.hasOwn(REASONS, code) ? REASONS[code]! : code;

const PROVIDERS: Readonly<Record<string, string>> = localized(() => ({
  jira: t("Jira"),
  linear: t("Linear"),
  github: "GitHub",
}));

export const ticketProvider = (code: string): string =>
  Object.hasOwn(PROVIDERS, code) ? PROVIDERS[code]! : code;

const RESULTS: Readonly<Record<string, string>> = localized(() => ({
  APPROVED: t(
    "Aprobada. AKP volverá a leer el ticket y escribirá solo si no ha cambiado.",
  ),
  REJECTED: t("Rechazada. No se escribirá nada en el ticket."),
  REQUESTED: t(
    "Pedido. Si la política lo exige, espera aprobación aquí abajo.",
  ),
  TICKET_CREATE_TARGET_NOT_ALLOWED: t(
    "En ese sitio no se pueden crear tickets desde AKP.",
  ),
  TICKET_WRITE_APPROVER_NOT_HUMAN: t(
    "No se ha decidido nada: solo puede decidir una persona.",
  ),
  TICKET_WRITE_INTENT_NOT_FOUND: t(
    "No se ha decidido nada: esa petición ya no existe o no puedes verla.",
  ),
  VAULT_ACCESS_DENIED: t(
    "No se ha decidido nada: hace falta administrar toda la base.",
  ),
  PERMISSION_DENIED: t("No se ha decidido nada: tu cuenta no tiene permiso."),
}));

/** The outcome of a decision; an unknown code is kept in the text. */
export const ticketResult = (code: string): { ok: boolean; text: string } => ({
  ok: ["APPROVED", "REJECTED", "REQUESTED"].includes(code),
  text: Object.hasOwn(RESULTS, code)
    ? RESULTS[code]!
    : t`No se pudo completar (${code}).`,
});
