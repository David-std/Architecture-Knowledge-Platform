import type { CompilationPlan } from "@akp/compiler";
import type { LookAtOriginal } from "@akp/contracts";
import { inertMarkdown, type ValidationIssue } from "@akp/validation";
import { sourceDraft } from "./version-supersession.js";

export interface InertPart {
  path: string;
  excerpt: string;
}

/**
 * A source is never thrown away for what it says: what could act is written
 * so that it cannot, and whoever reviews is told. Returns the plan ready to
 * draft and the paths where it had to be done.
 */
export function withInertDrafts(plan: CompilationPlan): {
  plan: CompilationPlan;
  madeInert: InertPart[];
} {
  const madeInert: InertPart[] = [];
  const proposedChanges = plan.proposedChanges.map((change) => {
    const head =
      /^---\r?\n[\s\S]*?\r?\n---\r?\n/u.exec(change.content)?.[0] ?? "";
    const body = change.content.slice(head.length);
    const inert = inertMarkdown(body);
    if (inert === body) return change;
    // The place it starts at, so that whoever reviews sees what it was.
    let at = 0;
    while (inert[at] === body[at]) at += 1;
    madeInert.push({
      path: change.path,
      excerpt: body
        .slice(Math.max(0, at - 20), at + 100)
        .replace(/\s+/gu, " ")
        .trim(),
    });
    return { ...change, content: head + inert };
  });
  return {
    plan: madeInert.length ? { ...plan, proposedChanges } : plan,
    madeInert,
  };
}

/** Why the text of a source is not enough to know what it shows, if so. */
export function lookAtOriginal(input: {
  mediaType: string;
  extractionWarnings: readonly string[];
}): LookAtOriginal | null {
  const warned = (code: string) =>
    input.extractionWarnings.some((warning) => warning.startsWith(code));
  if (warned("OCR_NO_TEXT_DETECTED")) return "NO_TEXT";
  if (input.mediaType.startsWith("image/")) return "PICTURE";
  return warned("OCR_LOW_CONFIDENCE_WORDS_PRESENT") ? "READ_WITH_DOUBTS" : null;
}

/** The plan with that said in the draft, where it stays once approved. */
export function withLookAtOriginal(
  plan: CompilationPlan,
  sourceId: string,
  reason: LookAtOriginal | null,
): CompilationPlan {
  const draft = reason ? sourceDraft(plan, sourceId) : undefined;
  if (!draft) return plan;
  const content = draft.content.replace(
    /^(---\r?\n[\s\S]*?)(\r?\n---\r?\n)/u,
    (_, head: string, end: string) =>
      `${head}\nlook_at_original: ${reason}${end}`,
  );
  return {
    ...plan,
    proposedChanges: plan.proposedChanges.map((change) =>
      change === draft ? { ...change, content } : change,
    ),
  };
}

/** What whoever reviews an ingested source should look at first. */
export function sourceWarnings(input: {
  plan: CompilationPlan;
  madeInert: readonly InertPart[];
  extractionWarnings: readonly string[];
}): Array<ValidationIssue & { path: string; excerpt?: string }> {
  const path = input.plan.proposedChanges[0]?.path ?? "";
  return [
    ...input.madeInert.map((each) => ({
      code: "ACTIVE_MARKUP_MADE_INERT",
      severity: "WARNING" as const,
      message:
        "The source has code that could run; it is shown as text and does nothing.",
      path: each.path,
      excerpt: each.excerpt,
    })),
    ...(input.extractionWarnings.some((warning) =>
      warning.startsWith("OCR_NO_TEXT_DETECTED"),
    )
      ? [
          {
            code: "SOURCE_WITHOUT_TEXT",
            severity: "WARNING" as const,
            message:
              "No text could be read in the source; look at the original.",
            path,
          },
        ]
      : []),
    ...(input.extractionWarnings.some((warning) =>
      warning.startsWith("OCR_LOW_CONFIDENCE_WORDS_PRESENT"),
    )
      ? [
          {
            code: "SOURCE_READ_WITH_DOUBTS",
            severity: "WARNING" as const,
            message:
              "Some words of the picture were read with low confidence; compare them with the original.",
            path,
          },
        ]
      : []),
  ];
}

/** A document's text without what identifies one reading of its original. */
const readingOf = (markdown: string) =>
  markdown
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/u, "")
    .split(/\r?\n/u)
    .filter(
      (line) =>
        !/^- (?:Stable source reference|Canonical source artifact ID|Extraction status):/u.test(
          line,
        ),
    )
    .join("\n")
    .trim();

/** Whether reading an original again gave the text its document has. */
export function readsTheSame(
  plan: CompilationPlan,
  sourceId: string,
  document: string,
): boolean {
  const draft = sourceDraft(plan, sourceId);
  return !!draft && readingOf(draft.content) === readingOf(document);
}
