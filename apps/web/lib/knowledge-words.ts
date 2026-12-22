import type { Tone } from "../app/components/ui";

/** Spanish words for the codes of documents, sources and their relations. */
const lookup = (
  words: Readonly<Record<string, string>>,
  code: string,
): string => (Object.hasOwn(words, code) ? words[code]! : code);

const DOCUMENT_TYPES: Readonly<Record<string, string>> = {
  rule: "Regla",
  decision: "Decisión",
  claim: "Afirmación",
  concept: "Concepto",
  example: "Ejemplo",
  counterexample: "Contraejemplo",
  workflow: "Proceso",
  profile: "Perfil",
  evidence: "Evidencia",
  source: "Fuente",
  "source-summary": "Resumen de una fuente",
};

/** What a document is; an unknown type is shown as it is written. */
export const documentTypeLabel = (type: string): string =>
  lookup(DOCUMENT_TYPES, type);

const CODE_KINDS: Readonly<Record<string, string>> = {
  function: "Función",
  method: "Método",
  class: "Clase",
  interface: "Interfaz",
  type: "Tipo",
  variable: "Variable",
  module: "Módulo",
  file: "Archivo",
  package: "Paquete",
  service: "Servicio",
  repository: "Repositorio",
  test: "Prueba",
};

/** What an element of code or of a system is. */
export function elementKindLabel(kind: string): string {
  const key = kind.toLowerCase();
  return Object.hasOwn(CODE_KINDS, key) ? CODE_KINDS[key]! : kind;
}

export interface StateWords {
  label: string;
  tone: Tone;
}

/** Whether a document still holds, from its lifecycle and its freshness. */
export function validityState(
  lifecycle: string,
  freshness?: string | null,
): StateWords {
  const cycle = lifecycle.toUpperCase();
  if (cycle === "DISPUTED") return { label: "En disputa", tone: "attention" };
  if (cycle === "DRAFT") return { label: "Sin publicar", tone: "attention" };
  if (cycle !== "ACTIVE")
    return { label: "Ya no está vigente", tone: "critical" };
  if (!freshness) return { label: "Activo", tone: "quiet" };
  return ["CURRENT", "FRESH", "READY"].includes(freshness.toUpperCase())
    ? { label: "Vigente", tone: "ok" }
    : { label: "Puede estar anticuado", tone: "attention" };
}

const DOMAINS: Readonly<Record<string, string>> = {
  EPISTEMIC: "Documentos",
  SOFTWARE_CATALOG: "Catálogo de software",
  CODE: "Código",
  RUNTIME: "Sistemas en ejecución",
  TEMPORAL: "Historia",
  WORK: "Trabajo",
  COMMUNITY: "Temas",
};
export const domainLabel = (domain: string): string => lookup(DOMAINS, domain);

const RELATIONS: Readonly<Record<string, string>> = {
  derives_from: "procede de",
  supports: "respalda",
  supported_by: "está respaldado por",
  contradicts: "contradice",
  supersedes: "sustituye a",
  implements: "implementa",
  applies_to: "se aplica a",
  example_of: "es un ejemplo de",
  counterexample_of: "es un contraejemplo de",
  uses: "usa",
  requires: "requiere",
  validated_by: "está validado por",
  produces: "produce",
  consumed_by: "lo consume",
  related_to: "está relacionado con",
  rationale_ref: "se justifica en",
  calls: "llama a",
  imports: "importa",
  tests: "prueba",
  contains: "contiene",
  depends_on: "depende de",
};

/** A relation as a verb, to be read between its two ends. */
export function relationLabel(type: string): string {
  const key = type.toLowerCase();
  return Object.hasOwn(RELATIONS, key) ? RELATIONS[key]! : type;
}

const DERIVATIONS: Readonly<Record<string, string>> = {
  SOURCE_EXPLICIT: "Escrita en la fuente",
  HUMAN_ASSERTED: "Declarada por una persona",
  DETERMINISTIC_EXTRACTED: "Leída del texto con reglas fijas",
  STATICALLY_RESOLVED: "Obtenida al analizar el código",
  MODEL_INFERRED: "Propuesta por un modelo",
  RUNTIME_OBSERVED: "Observada en ejecución",
  DYNAMICALLY_PROVEN: "Comprobada en ejecución",
  DERIVED_SUMMARY: "Resumida a partir de otras",
};

/** Where a relation comes from; relations between documents record none. */
export const derivationLabel = (derivation: string | null | undefined) =>
  derivation
    ? lookup(DERIVATIONS, derivation)
    : "Enlace o campo del propio documento";

const MEDIA: Readonly<Record<string, string>> = {
  "application/pdf": "PDF",
  "text/markdown": "Texto Markdown",
  "text/plain": "Texto",
  "text/csv": "Tabla CSV",
  "text/html": "Página web",
  "image/png": "Imagen PNG",
  "image/jpeg": "Imagen JPEG",
  "image/webp": "Imagen WebP",
  "image/tiff": "Imagen TIFF",
  "audio/mpeg": "Audio MP3",
  "audio/wav": "Audio WAV",
  "audio/x-wav": "Audio WAV",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "Documento de Word",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    "Presentación de PowerPoint",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
    "Hoja de Excel",
};

/** What a file is, for a person who does not read MIME types. */
export function mediaLabel(mediaType: string | null | undefined): string {
  const type = mediaType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (Object.hasOwn(MEDIA, type)) return MEDIA[type]!;
  if (type.startsWith("image/")) return "Imagen";
  if (type.startsWith("audio/")) return "Audio";
  if (type.startsWith("text/")) return "Texto";
  return "Archivo de otro tipo";
}

const SOURCE_STATES: Readonly<Record<string, StateWords>> = {
  ACTIVE: { label: "Versión actual", tone: "ok" },
  SUPERSEDED: { label: "Sustituida por otra versión", tone: "attention" },
  RETIRED: { label: "Retirada", tone: "critical" },
};
export const sourceState = (status: string): StateWords =>
  Object.hasOwn(SOURCE_STATES, status)
    ? SOURCE_STATES[status]!
    : { label: status, tone: "quiet" };

/**
 * A date the API sent as text. Some list endpoints return an empty object
 * in place of a date; that, like any other shape, is a missing date.
 */
export const dateText = (value: unknown): string | null =>
  typeof value === "string" && !Number.isNaN(new Date(value).valueOf())
    ? value
    : null;

/** A readable name taken from a file path, for a document without a title. */
export function nameFromPath(path: string): string {
  const file = path.split(/[\\/]/u).at(-1) ?? path;
  const words = file
    .replace(/\.[a-z0-9]{1,8}$/iu, "")
    .replace(/[-_]+/gu, " ")
    .trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : path;
}
