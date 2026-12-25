import { localized, t } from "./i18n";
/** Presentation rules for knowledge bases (vaults) in the Web. */
import type { StateWords } from "./knowledge-words";

export interface IndexRevision {
  vault_id: string;
  corpus_revision: string;
  lexical_revision: string | null;
  vector_revision: string | null;
  status: string;
  warnings?: unknown[];
}

/**
 * Plain-language index state for a vault: whether search sees the current
 * corpus revision, and whether semantic search is available for it.
 */
export function indexState(
  index: IndexRevision | undefined,
): StateWords & { detail: string } {
  if (!index)
    return {
      label: t("Sin indexar"),
      tone: "quiet",
      detail: t("Todavía no se puede buscar en esta base."),
    };
  const lexical = index.lexical_revision === index.corpus_revision;
  const vector = index.vector_revision === index.corpus_revision;
  if (index.status === "CONSISTENT" && lexical)
    return {
      label: t("Al día"),
      tone: "ok",
      detail: vector
        ? t(
            "Se puede buscar por palabras y por significado en la última versión.",
          )
        : t(
            "Se puede buscar por palabras en la última versión; por significado, todavía no.",
          ),
    };
  // Not something to wait for: whoever runs the server has to act.
  const warned = (code: string) => (index.warnings ?? []).includes(code);
  if (lexical && warned("VECTOR_PROVIDER_NOT_CONFIGURED"))
    return {
      label: t("Solo por palabras"),
      tone: "attention",
      detail: t(
        "Se busca por palabras. Este servidor no tiene ningún modelo para buscar por significado.",
      ),
    };
  if (
    lexical &&
    (warned("VECTOR_BUILD_FAILED") ||
      warned("VECTOR_PROVIDER_CONFIGURATION_INVALID"))
  )
    return {
      label: t("Solo por palabras"),
      tone: "critical",
      detail: t(
        "Se busca por palabras. Falló la preparación de la búsqueda por significado: prueba a reindexar la base.",
      ),
    };
  return {
    label: lexical ? t("Indexando") : t("Desactualizado"),
    tone: "attention",
    detail: t("La búsqueda todavía no incluye los últimos cambios de la base."),
  };
}

const CHANNEL_LABELS: Record<string, string> = localized(() => ({
  exact: t("Identificador exacto"),
  lexical: t("Palabras"),
  vector: t("Significado"),
  graph: t("Relaciones"),
  "entity-graph": t("Grafo de entidades"),
  rerank: t("Reordenado por relevancia"),
}));

/** Human labels for the retrieval channels named in a hit's reasons. */
export function retrievalChannels(reasons: readonly string[]): string[] {
  const channels = new Set<string>();
  for (const reason of reasons) {
    const channel = reason.split(":")[0]?.toLowerCase() ?? "";
    if (channel.includes("rerank")) channels.add(CHANNEL_LABELS.rerank!);
    else if (CHANNEL_LABELS[channel]) channels.add(CHANNEL_LABELS[channel]!);
  }
  return [...channels];
}

/** Clamp an untrusted page number from the query string. */
export function pageNumber(raw: string | undefined): number {
  const value = Number.parseInt(raw ?? "1", 10);
  return Number.isSafeInteger(value) && value > 0 ? Math.min(value, 10_000) : 1;
}
