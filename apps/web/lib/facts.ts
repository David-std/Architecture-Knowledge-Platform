import { localized, t } from "./i18n";
/** Names the console gives to the fields a document or record stores. */
const FIELD_LABELS: Readonly<Record<string, string>> = localized(() => ({
  id: "Identificador",
  type: t("Tipo"),
  title: t("Título"),
  status: t("Estado"),
  knowledge_layer: t("Capa"),
  trust_tier: t("Confianza"),
  source_id: t("Fuente"),
  source_artifact_id: t("Lectura guardada"),
  source_ref: t("Referencia de la fuente"),
  source_sha256: t("Huella del original"),
  media_type: t("Formato"),
  extractor: t("Lector"),
  extractor_version: t("Versión del lector"),
  document_artifact_schema_version: t("Versión del formato"),
}));

export const fieldLabel = (name: string): string =>
  Object.hasOwn(FIELD_LABELS, name) ? FIELD_LABELS[name]! : name;

/**
 * Whether a value is something a person would paste elsewhere: an id, hash,
 * path, address or code. Words, small numbers and sentences are read, not
 * copied, so they are shown as text.
 */
export function isReference(value: string): boolean {
  if (/\s/u.test(value) || value.length < 8) return false;
  return (
    /^[0-9a-f-]{16,}$/iu.test(value) ||
    /[/\\:@_]/u.test(value) ||
    (/\d/u.test(value) && value.length >= 12)
  );
}

/** "12 KB": how much a raw record holds. */
export function textSize(text: string): string {
  const bytes = new TextEncoder().encode(text).length;
  return bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`;
}
