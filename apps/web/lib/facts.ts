/** Names the console gives to the fields a document or record stores. */
const FIELD_LABELS: Readonly<Record<string, string>> = {
  id: "Identificador",
  type: "Tipo",
  title: "Título",
  status: "Estado",
  knowledge_layer: "Capa",
  trust_tier: "Confianza",
  source_id: "Fuente",
  source_artifact_id: "Lectura guardada",
  source_ref: "Referencia de la fuente",
  source_sha256: "Huella del original",
  media_type: "Formato",
  extractor: "Lector",
  extractor_version: "Versión del lector",
  document_artifact_schema_version: "Versión del formato",
};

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
