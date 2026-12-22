import type { Tone } from "../app/components/ui";

/** Where the processing of a document stands, in words. */
const STATES: Readonly<Record<string, [label: string, tone: Tone]>> = {
  RECEIVED: ["En cola", "quiet"],
  HASHED: ["En proceso", "quiet"],
  STORED: ["En proceso", "quiet"],
  NORMALIZING: ["Leyendo el documento", "quiet"],
  ANALYZING: ["Analizando", "quiet"],
  PLANNED: ["Preparando la propuesta", "quiet"],
  DRAFTED: ["Preparando la propuesta", "quiet"],
  VALIDATING: ["Comprobando la propuesta", "quiet"],
  REVIEW_REQUIRED: ["Espera tu revisión", "attention"],
  AUTO_APPROVED: ["Aprobado por la política", "ok"],
  MERGED: ["Publicado, falta indexar", "quiet"],
  INDEXED: ["Ya se puede buscar", "ok"],
  EVALUATED: ["Ya se puede buscar", "ok"],
  COMPLETED: ["Terminado", "ok"],
  NO_MATERIAL: ["Sin contenido nuevo", "quiet"],
  CANCELLED: ["Cancelado", "quiet"],
  FAILED: ["Falló", "critical"],
  QUARANTINED: ["Apartado por seguridad", "critical"],
};

export function jobState(state: string): { label: string; tone: Tone } {
  const known = Object.hasOwn(STATES, state) ? STATES[state] : undefined;
  return known
    ? { label: known[0], tone: known[1] }
    : { label: state, tone: "quiet" };
}

/** A job that waits for a person is not stuck, whatever its age. */
export const waitsForPerson = (state: string) => state === "REVIEW_REQUIRED";
