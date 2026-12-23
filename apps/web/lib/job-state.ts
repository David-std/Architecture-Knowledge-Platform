import { localized, t } from "./i18n";
import type { Tone } from "../app/components/ui";

/** Where the processing of a document stands, in words. */
const STATES: Readonly<Record<string, [label: string, tone: Tone]>> = localized(
  () => ({
    RECEIVED: [t("En cola"), "quiet"],
    HASHED: [t("En proceso"), "quiet"],
    STORED: [t("En proceso"), "quiet"],
    NORMALIZING: [t("Leyendo el documento"), "quiet"],
    ANALYZING: [t("Analizando"), "quiet"],
    PLANNED: [t("Preparando la propuesta"), "quiet"],
    DRAFTED: [t("Preparando la propuesta"), "quiet"],
    VALIDATING: [t("Comprobando la propuesta"), "quiet"],
    REVIEW_REQUIRED: [t("Espera tu revisión"), "attention"],
    AUTO_APPROVED: [t("Aprobado por la política"), "ok"],
    MERGED: [t("Publicado, falta indexar"), "quiet"],
    INDEXED: [t("Ya se puede buscar"), "ok"],
    EVALUATED: [t("Ya se puede buscar"), "ok"],
    COMPLETED: [t("Terminado"), "ok"],
    NO_MATERIAL: [t("Sin contenido nuevo"), "quiet"],
    CANCELLED: [t("Cancelado"), "quiet"],
    FAILED: [t("Falló"), "critical"],
    QUARANTINED: [t("Apartado por seguridad"), "critical"],
  }),
);

export function jobState(state: string): { label: string; tone: Tone } {
  const known = Object.hasOwn(STATES, state) ? STATES[state] : undefined;
  return known
    ? { label: known[0], tone: known[1] }
    : { label: state, tone: "quiet" };
}

/** A job that waits for a person is not stuck, whatever its age. */
export const waitsForPerson = (state: string) => state === "REVIEW_REQUIRED";
