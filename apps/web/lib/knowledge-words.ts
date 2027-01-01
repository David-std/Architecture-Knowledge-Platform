import { localized, t } from "./i18n";
import type { Tone } from "../app/components/ui";

/** Spanish words for the codes of documents, sources and their relations. */
const lookup = (
  words: Readonly<Record<string, string>>,
  code: string,
): string => (Object.hasOwn(words, code) ? words[code]! : code);

const DOCUMENT_TYPES: Readonly<Record<string, string>> = localized(() => ({
  rule: t("Regla"),
  decision: t("Decisión"),
  claim: t("Afirmación"),
  concept: t("Concepto"),
  example: t("Ejemplo"),
  counterexample: t("Contraejemplo"),
  workflow: t("Proceso"),
  profile: t("Perfil"),
  evidence: t("Evidencia"),
  source: t("Fuente"),
  "source-summary": t("Resumen de una fuente"),
}));

/** What a document is; a type the team added is said with its own name. */
export function documentTypeLabel(type: string): string {
  const known = lookup(DOCUMENT_TYPES, type);
  return known === type ? spoken(type) : known;
}

const spoken = (name: string) => {
  const words = name.replace(/[-_]+/gu, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const CODE_KINDS: Readonly<Record<string, string>> = localized(() => ({
  function: t("Función"),
  method: t("Método"),
  class: t("Clase"),
  interface: t("Interfaz"),
  type: t("Tipo"),
  variable: t("Variable"),
  module: t("Módulo"),
  file: t("Archivo"),
  package: t("Paquete"),
  service: t("Servicio"),
  repository: t("Repositorio"),
  test: t("Prueba"),
  other: t("Otra parte"),
}));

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
  if (cycle === "DISPUTED")
    return { label: t("En disputa"), tone: "attention" };
  if (cycle === "DRAFT") return { label: t("Sin publicar"), tone: "attention" };
  if (cycle !== "ACTIVE")
    return { label: t("Ya no está vigente"), tone: "critical" };
  if (!freshness) return { label: t("Vigente"), tone: "ok" };
  return ["CURRENT", "FRESH", "READY"].includes(freshness.toUpperCase())
    ? { label: t("Vigente"), tone: "ok" }
    : { label: t("Puede estar anticuado"), tone: "attention" };
}

const DOMAINS: Readonly<Record<string, string>> = localized(() => ({
  EPISTEMIC: t("Documentos"),
  SOFTWARE_CATALOG: t("Catálogo de software"),
  CODE: t("Código"),
  RUNTIME: t("Sistemas en ejecución"),
  TEMPORAL: t("Historia"),
  WORK: t("Trabajo"),
  COMMUNITY: t("Temas"),
}));
export const domainLabel = (domain: string): string => lookup(DOMAINS, domain);

const RELATIONS: Readonly<Record<string, string>> = localized(() => ({
  derives_from: t("procede de"),
  supports: t("respalda"),
  supported_by: t("está respaldado por"),
  contradicts: t("contradice"),
  supersedes: t("sustituye a"),
  implements: t("implementa"),
  applies_to: t("se aplica a"),
  example_of: t("es un ejemplo de"),
  counterexample_of: t("es un contraejemplo de"),
  uses: t("usa"),
  requires: t("requiere"),
  validated_by: t("está validado por"),
  produces: t("produce"),
  consumed_by: t("lo consume"),
  related_to: t("está relacionado con"),
  rationale_ref: t("se justifica en"),
  calls: t("llama a"),
  imports: t("importa"),
  tests: t("prueba"),
  contains: t("contiene"),
  depends_on: t("depende de"),
  mentions: t("menciona"),
  references: t("usa por referencia a"),
  inherits: t("hereda de"),
}));

/** A relation as a verb, to be read between its two ends. */
export function relationLabel(type: string): string {
  const key = type.toLowerCase();
  return Object.hasOwn(RELATIONS, key) ? RELATIONS[key]! : spoken(type);
}

const DERIVATIONS: Readonly<Record<string, string>> = localized(() => ({
  SOURCE_EXPLICIT: t("Escrita en la fuente"),
  HUMAN_ASSERTED: t("Declarada por una persona"),
  DETERMINISTIC_EXTRACTED: t("Leída del texto con reglas fijas"),
  STATICALLY_RESOLVED: t("Obtenida al analizar el código"),
  MODEL_INFERRED: t("Propuesta por un modelo"),
  RUNTIME_OBSERVED: t("Observada en ejecución"),
  DYNAMICALLY_PROVEN: t("Comprobada en ejecución"),
  DERIVED_SUMMARY: t("Resumida a partir de otras"),
}));

/** Where a relation comes from; relations between documents record none. */
export const derivationLabel = (derivation: string | null | undefined) =>
  derivation
    ? lookup(DERIVATIONS, derivation)
    : t("Enlace o campo del propio documento");

const MEDIA: Readonly<Record<string, string>> = localized(() => ({
  "application/pdf": "PDF",
  "text/markdown": t("Texto Markdown"),
  "text/plain": t("Texto"),
  "text/csv": t("Tabla CSV"),
  "text/html": t("Página web"),
  "application/epub+zip": t("Libro EPUB"),
  "image/png": t("Imagen PNG"),
  "image/jpeg": t("Imagen JPEG"),
  "image/webp": t("Imagen WebP"),
  "image/tiff": t("Imagen TIFF"),
  "audio/mpeg": t("Audio MP3"),
  "audio/wav": t("Audio WAV"),
  "audio/x-wav": t("Audio WAV"),
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    t("Documento de Word"),
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    t("Presentación de PowerPoint"),
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
    t("Hoja de Excel"),
}));

/** What a file is, for a person who does not read MIME types. */
export function mediaLabel(mediaType: string | null | undefined): string {
  const type = mediaType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (Object.hasOwn(MEDIA, type)) return MEDIA[type]!;
  if (type.startsWith("image/")) return t("Imagen");
  if (type.startsWith("audio/")) return t("Audio");
  if (type.startsWith("text/")) return t("Texto");
  return t("Archivo de otro tipo");
}

const EXTENSIONS: Readonly<Record<string, string>> = {
  pdf: "application/pdf",
  md: "text/markdown",
  txt: "text/plain",
  csv: "text/csv",
  html: "text/html",
  htm: "text/html",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  tif: "image/tiff",
  tiff: "image/tiff",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  epub: "application/epub+zip",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

/** What a document was read from, when its title is still the file's name. */
export function fileKind(title: string): string | null {
  const extension = /\.([a-z0-9]{2,5})$/iu.exec(title.trim())?.[1];
  const type = extension && EXTENSIONS[extension.toLowerCase()];
  return type ? mediaLabel(type) : null;
}

const SOURCE_STATES: Readonly<Record<string, StateWords>> = localized(() => ({
  ACTIVE: { label: t("Versión actual"), tone: "ok" },
  SUPERSEDED: { label: t("Sustituida por otra versión"), tone: "attention" },
  RETIRED: { label: t("Retirada"), tone: "critical" },
}));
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
