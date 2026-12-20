/** Presentation rules for knowledge bases (vaults) in the Web. */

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
export function indexState(index: IndexRevision | undefined): {
  label: string;
  tone: "ok" | "warn" | "muted";
  detail: string;
} {
  if (!index)
    return {
      label: "Sin indexar",
      tone: "muted",
      detail: "Todavía no hay un índice para esta base.",
    };
  const lexical = index.lexical_revision === index.corpus_revision;
  const vector = index.vector_revision === index.corpus_revision;
  if (index.status === "CONSISTENT" && lexical)
    return {
      label: "Al día",
      tone: "ok",
      detail: vector
        ? "Búsqueda por palabras y semántica sobre la última revisión."
        : "Búsqueda por palabras al día; la semántica no está indexada.",
    };
  return {
    label: lexical ? "Indexando" : "Desactualizado",
    tone: "warn",
    detail: "La búsqueda todavía no refleja la última revisión de la base.",
  };
}

const CHANNEL_LABELS: Record<string, string> = {
  exact: "Identificador exacto",
  lexical: "Palabras",
  vector: "Semántica",
  graph: "Relaciones",
  "entity-graph": "Grafo de entidades (beta)",
  rerank: "Reordenado por relevancia",
};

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

export function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleDateString("es-ES", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      });
}

/** Clamp an untrusted page number from the query string. */
export function pageNumber(raw: string | undefined): number {
  const value = Number.parseInt(raw ?? "1", 10);
  return Number.isSafeInteger(value) && value > 0 ? Math.min(value, 10_000) : 1;
}
