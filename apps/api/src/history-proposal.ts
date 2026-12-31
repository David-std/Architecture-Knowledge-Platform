import type { HistoryProposal } from "@akp/contracts";
import type { HistoryEntry } from "@akp/postgres";
import { foldWord } from "@akp/retrieval";

/** An approved document that speaks of what is decided. */
export interface Related {
  documentId: string;
  title: string;
  excerpt: string;
}

/** The same, as it has to be written again or named. */
export interface ApprovedDocument {
  id: string;
  path: string;
  externalId: string | null;
  title: string;
  type: string;
  layer: string | null;
  frontmatter: Record<string, unknown>;
}

const VERDICTS = {
  AGREES: "Coincide con",
  AMENDS: "Cambia una parte de",
  REPLACES: "Reemplaza a",
  CONTRADICTS: "Contradice a",
  UNRELATED: "No tiene que ver con",
} as const;

const oneLine = (text: string) => text.replace(/\s+/gu, " ").trim();

/** Whole words, and said when it is cut: "60" cut to "6" is another rule. */
function shortTitle(text: string, longest = 140): string {
  const line = oneLine(text).replace(/[.;,]+$/u, "");
  return line.length <= longest
    ? line
    : `${line.slice(0, longest).replace(/\s+\S*$/u, "")}…`;
}

/** Frontmatter as YAML, of which JSON is a part. */
const headOf = (fields: Record<string, unknown>): string =>
  `---\n${Object.entries(fields)
    .map(([name, value]) => `${name}: ${JSON.stringify(value)}`)
    .join("\n")}\n---`;

/**
 * The changes of a proposal: a document with its decisions, what was decided
 * and why, what was left aside and how it stands beside what is
 * approved; and the documents of which a part changes, as they will be. One
 * review approves it all, so two rules that say the opposite are never in
 * force together.
 */
export function proposedChanges(input: {
  entry: HistoryEntry;
  decisions: readonly number[];
  kind: HistoryProposal["kind"];
  evaluation: HistoryProposal["evaluation"];
  approved: readonly ApprovedDocument[];
}): Array<{ path: string; content: string; title: string; reason: string }> {
  const { entry, kind } = input;
  const known = new Map(input.approved.map((one) => [one.id, one]));
  const beside = input.evaluation.flatMap((one) => {
    const document = known.get(one.documentId);
    return document && one.verdict !== "UNRELATED"
      ? [{ ...one, document }]
      : [];
  });
  const replaced = beside
    .filter(({ verdict }) => verdict === "REPLACES")
    .map(({ document }) => document.externalId ?? document.path);
  const layer = kind === "policy" ? "policies" : "decisions";
  const part = (name: string, text: string | undefined) =>
    text ? [`## ${name}`, text] : [];
  const chosen = input.decisions.map(
    (index) => entry.content.decisions[index]!,
  );
  // One document for what goes together: each decision by itself would repeat
  // the same reasons and results, and fill every search with them.
  const alone = chosen.length === 1;
  // All it decides, and not the title of the entry: whoever sees only the
  // title has to know what it touches.
  const title = alone
    ? shortTitle(chosen[0]!.decision)
    : [
        ...chosen.slice(0, 3).map(({ decision }) => shortTitle(decision, 70)),
        ...(chosen.length > 3 ? [`y ${chosen.length - 3} más`] : []),
      ].join("; ");
  const slug = foldWord(title)
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 60)
    .replace(/-+$/u, "");
  const written = {
    title,
    path: `${layer}/${entry.id.slice(0, 8)}-${input.decisions.map((index) => index + 1).join("-")}-${slug || kind}.md`,
    content: `${[
      headOf({
        // A policy is a rule that is kept with the policies: no profile has
        // to declare another type of document for it.
        type: kind === "policy" ? "rule" : kind,
        title,
        status: "ACTIVE",
        knowledge_layer: layer,
        ...(replaced.length ? { supersedes: replaced } : {}),
      }),
      `# ${title}`,
      ...chosen.flatMap((one) => [
        `## ${alone ? "Decisión" : shortTitle(one.decision, 90)}`,
        one.decision,
        `**Por qué:** ${one.why}`,
        ...(one.leftAside.length
          ? [
              "**Se dejó de lado:**",
              one.leftAside
                .map(
                  ({ option, why }) => `- ${oneLine(option)}: ${oneLine(why)}`,
                )
                .join("\n"),
            ]
          : []),
      ]),
      ...part("Resultados", entry.content.results),
      ...(entry.content.references.length
        ? [
            `Referencias: ${entry.content.references.map(({ value }) => value).join(", ")}.`,
          ]
        : []),
    ].join("\n\n")}\n`,
  };
  // For whoever reviews, and not in the document: once approved it would be
  // found, and confirmed, as if it said something of its own.
  const comparison = beside
    .map(
      ({ verdict, why, document }) =>
        `${VERDICTS[verdict]} «${oneLine(document.title)}»: ${oneLine(why)}`,
    )
    .map((line) => (/[.!?…]$/u.test(line) ? line : `${line}.`))
    .join("\n");
  const amended = beside.flatMap(({ newText, document }) =>
    newText
      ? [
          {
            title: document.title,
            // Proposals name a document as it is in the repository.
            path: document.path.replace(/^managed\//u, ""),
            content: `${headOf({
              // What a document from elsewhere may not have said of itself.
              type: document.type,
              title: document.title,
              status: "ACTIVE",
              knowledge_layer: document.layer ?? document.type,
              ...document.frontmatter,
            })}\n\n${newText.trim()}\n`,
          },
        ]
      : [],
  );
  return [written, ...amended].map((change) => ({
    ...change,
    reason: [`Del historial: ${entry.title}.`, comparison]
      .filter(Boolean)
      .join("\n"),
  }));
}
