import { t } from "./i18n";
/**
 * A recognisable title for a proposal, taken only from what the proposal
 * itself says: its summary, the titles written in its documents or its path.
 */
export type ReviewLike = {
  impact_manifest?: unknown;
};

const FALLBACK_SUMMARY = "Create a provenance-preserving";

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const text = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/** The `title:` of a document's front matter, without its quotes. */
function frontmatterTitle(content: unknown): string | null {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text(content) ?? "")?.[1];
  const raw = /^title:[ \t]*(.+)$/mu.exec(block ?? "")?.[1]?.trim();
  if (!raw) return null;
  const quoted = /^(['"])(.*)\1$/u.exec(raw);
  return text(quoted ? quoted[2]!.replaceAll("''", "'") : raw);
}

export type ReviewDescription = {
  title: string;
  /** The document it brings in, by its own title, when it says so. */
  subject?: string;
  /** What kind of change it is, in words. */
  kind: string;
  /** Why it was proposed, when the author said so. */
  reason: string | null;
  paths: string[];
};

export function describeReview(review: ReviewLike): ReviewDescription {
  const impact = record(review.impact_manifest);
  const changes = (
    Array.isArray(impact.proposedChanges) ? impact.proposedChanges : []
  ).map(record);
  const paths = changes.flatMap((change) => text(change.path) ?? []);
  const summary = text(impact.summary);
  const documentTitle = frontmatterTitle(
    changes[0]?.content ?? changes[0]?.contentStart,
  );
  const fromSource = Boolean(impact.sourceId);
  const more =
    changes.length > 1 ? t` y ${changes.length - 1} documento(s) más` : "";

  if (fromSource && (!summary || summary.startsWith(FALLBACK_SUMMARY)))
    return {
      title: documentTitle
        ? t`Incorporar «${documentTitle}»${more}`
        : t("Incorporar un documento subido"),
      ...(documentTitle ? { subject: documentTitle } : {}),
      kind: t("Documento incorporado"),
      reason: null,
      paths,
    };
  const reasons = changes[0]?.reasons;
  return {
    title:
      summary ??
      documentTitle ??
      (paths[0] ? t`Cambio en ${paths[0]}` : t("Propuesta sin título")),
    kind: fromSource
      ? "Documento incorporado"
      : changes.every((change) => change.operation === "CREATE")
        ? "Conocimiento nuevo"
        : "Cambio en conocimiento",
    reason: text(Array.isArray(reasons) ? reasons[0] : undefined),
    paths,
  };
}
