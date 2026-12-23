import { t } from "./i18n";
import { akpOptional } from "./api";
import { documentTypeLabel } from "./knowledge-words";

/** Something the platform already has, offered instead of typed. */
export interface KnownReference {
  /** What is stored: a path, a source or a link that finds it again. */
  value: string;
  label: string;
  kind: string;
}

/**
 * The documents and sources of a base a person can already read. Only for
 * choosing: the API checks the access again when the form is sent.
 */
export async function knownReferences(
  vaultId: string,
): Promise<KnownReference[]> {
  const [documents, sources] = await Promise.all([
    akpOptional<{
      documents: Array<{ path: string; title: string; type?: string }>;
    }>(`/v1/vaults/${encodeURIComponent(vaultId)}/documents?limit=100`),
    akpOptional<{
      sources: Array<{
        id: string;
        vault_id?: string | null;
        title?: string | null;
      }>;
    }>("/v1/sources"),
  ]);
  return [
    ...(documents?.documents ?? []).map(({ path, title, type }) => ({
      value: path,
      label: title,
      kind: type ? documentTypeLabel(type) : "Documento",
    })),
    ...(sources?.sources ?? [])
      .filter((source) => !source.vault_id || source.vault_id === vaultId)
      .map((source) => ({
        value: `source:${source.id}`,
        label: source.title ?? t("Fuente sin título"),
        kind: t("Fuente"),
      })),
  ];
}

/** The tickets and other work linked to a session, as references. */
export const workObjectReferences = (
  refs: ReadonlyArray<{ externalId: string; title?: string | null }>,
): KnownReference[] =>
  refs.map((ref) => ({
    value: ref.externalId,
    label: ref.title?.trim() || ref.externalId,
    kind: t("Trabajo"),
  }));
