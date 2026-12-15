/**
 * Conflict disclosure in answer text.
 *
 * When an answer's verified claims cite both reviewed and unreviewed
 * documents, and the platform already records an unresolved contradiction
 * between them (a contradiction cluster from review or assurance), the answer
 * must say so in its own text and name which side is reviewed. The text is a
 * fixed, localized template appended by the application after verification,
 * never asked of the model, so a Writer cannot drop or soften it. No new
 * semantic judgment is made here: without a recorded conflict nothing is
 * added.
 */

/** Trust tiers that come from review; anything else is an unreviewed source. */
export const REVIEWED_TRUST: ReadonlySet<string> = new Set([
  "HUMAN_REVIEWED",
  "ATTESTED",
]);

export const CITES_CONFLICTING_SOURCES = "CITES_CONFLICTING_SOURCES";

export interface CitedDocument {
  documentId: string;
  path: string;
  trust: string;
}

/** An unresolved contradiction cluster and its member documents. */
export interface RecordedConflict {
  id: string;
  members: readonly string[];
}

export interface AnswerSourceConflict {
  conflictId: string;
  reviewed: { documentId: string; path: string; trust: string }[];
  unreviewed: { documentId: string; path: string; trust: string }[];
}

const TEMPLATES = {
  en: {
    heading: "Conflicting sources:",
    sentence: (reviewed: string, unreviewed: string) =>
      `The reviewed source ${reviewed} conflicts with the unreviewed source ${unreviewed}; the conflict is not resolved, so rely on the reviewed source.`,
    join: " and ",
  },
  es: {
    heading: "Fuentes en conflicto:",
    sentence: (reviewed: string, unreviewed: string) =>
      `La fuente revisada ${reviewed} contradice a la fuente no revisada ${unreviewed}; el conflicto no está resuelto, así que prevalece la fuente revisada.`,
    join: " y ",
  },
} as const;

/**
 * Conflicts between reviewed and unreviewed cited documents, from the
 * recorded contradiction clusters. A cluster counts only when at least one
 * reviewed and one unreviewed document among the cited ones belong to it.
 */
export function reviewedUnreviewedConflicts(
  cited: readonly CitedDocument[],
  conflicts: readonly RecordedConflict[],
): AnswerSourceConflict[] {
  const byId = new Map(
    cited.map((document) => [document.documentId, document]),
  );
  const found: AnswerSourceConflict[] = [];
  for (const conflict of conflicts) {
    const members = [...new Set(conflict.members)]
      .map((documentId) => byId.get(documentId))
      .filter((document): document is CitedDocument => Boolean(document))
      .sort((a, b) => a.path.localeCompare(b.path));
    const describe = (document: CitedDocument) => ({
      documentId: document.documentId,
      path: document.path,
      trust: document.trust,
    });
    const reviewed = members.filter((m) => REVIEWED_TRUST.has(m.trust));
    const unreviewed = members.filter((m) => !REVIEWED_TRUST.has(m.trust));
    if (reviewed.length && unreviewed.length)
      found.push({
        conflictId: conflict.id,
        reviewed: reviewed.map(describe),
        unreviewed: unreviewed.map(describe),
      });
  }
  return found.sort((a, b) => a.conflictId.localeCompare(b.conflictId));
}

/** The disclosure sentence appended to the answer text, or null. */
export function conflictDisclosureText(
  conflicts: readonly AnswerSourceConflict[],
  language: "en" | "es",
): string | null {
  if (!conflicts.length) return null;
  const template = TEMPLATES[language];
  const quote = (paths: { path: string }[]) =>
    paths.map((document) => `"${document.path}"`).join(template.join);
  const sentences = conflicts.map((conflict) =>
    template.sentence(quote(conflict.reviewed), quote(conflict.unreviewed)),
  );
  return `${template.heading} ${sentences.join(" ")}`;
}

/** Appends the disclosure to an answer as its own paragraph. */
export function withConflictDisclosure(
  answer: string | null,
  disclosure: string | null,
): string | null {
  if (!disclosure) return answer;
  return answer?.trim() ? `${answer.trimEnd()}\n\n${disclosure}` : disclosure;
}
