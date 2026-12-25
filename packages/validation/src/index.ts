import matter from "gray-matter";
import { fromMarkdown } from "mdast-util-from-markdown";
import { z } from "zod";

const Frontmatter = z
  .object({
    type: z.string().min(1),
    title: z.string().min(1).optional(),
    description: z.string().min(1).optional(),
    status: z.string().min(1),
    knowledge_layer: z.string().min(1),
    id: z.string().min(1).optional(),
    sources: z.array(z.unknown()).optional(),
  })
  .passthrough();

/** Frontmatter fields every governed knowledge document must carry. */
export const REQUIRED_FRONTMATTER_FIELDS: readonly string[] = Object.entries(
  Frontmatter.shape,
)
  .filter(([, schema]) => !schema.isOptional())
  .map(([field]) => field);

export interface ValidationIssue {
  code: string;
  severity: "ERROR" | "WARNING";
  message: string;
}

const ACTIVE_HTML_TAG =
  /<\s*\/?\s*(?:script|iframe|object|embed|form|svg|math|style|link|meta|base)\b/i;
const ACTIVE_HTML_ATTRIBUTE = /\b(?:on[a-z]+|srcdoc)\s*=/i;
const DANGEROUS_URI =
  /(?:\]\(\s*|(?:href|src|xlink:href)\s*=\s*["']?\s*)(?:(?:javascript|vbscript)\s*:|data\s*:\s*text\/html)/i;

type Root = ReturnType<typeof fromMarkdown>;
type Node = Root | Root["children"][number];

function nodesOf(markdownBody: string): Node[] {
  const found: Node[] = [];
  const visit = (node: Node): void => {
    found.push(node);
    if ("children" in node) node.children.forEach(visit);
  };
  visit(fromMarkdown(markdownBody));
  return found;
}

/** Where a document shows code, which no reader runs. */
const codeRanges = (markdownBody: string): Array<[number, number]> =>
  nodesOf(markdownBody).flatMap((node): Array<[number, number]> => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    return (node.type === "code" || node.type === "inlineCode") &&
      start !== undefined &&
      end !== undefined
      ? [[start, end]]
      : [];
  });

/**
 * What in a Markdown document could act on whoever opens it, or null. It goes
 * by the structure of the document: what is written as code only shows itself,
 * and an attribute counts only inside a tag.
 */
export function unsafeGeneratedMarkup(markdownBody: string): string | null {
  let prose = markdownBody;
  for (const [start, end] of codeRanges(markdownBody))
    prose = prose.slice(0, start) + " ".repeat(end - start) + prose.slice(end);
  const html = nodesOf(markdownBody)
    .filter(({ type }) => type === "html")
    .map(({ position }) =>
      markdownBody.slice(position?.start.offset, position?.end.offset),
    )
    .join("\n");
  if (ACTIVE_HTML_TAG.test(prose)) return "ACTIVE_HTML_TAG";
  if (ACTIVE_HTML_ATTRIBUTE.test(html)) return "ACTIVE_HTML_ATTRIBUTE";
  if (DANGEROUS_URI.test(prose)) return "DANGEROUS_URI";
  return null;
}

const every = (pattern: RegExp) => new RegExp(pattern.source, "giu");

const inert = (text: string): string =>
  text
    .replace(every(ACTIVE_HTML_TAG), (tag) => tag.replace("<", "&lt;"))
    .replace(every(ACTIVE_HTML_ATTRIBUTE), (attribute) =>
      attribute.replace("=", "&#61;"),
    )
    .replace(every(DANGEROUS_URI), (uri) => uri.replace(/:/gu, "&#58;"));

/**
 * The same Markdown when nothing in it can act; otherwise with that written
 * so that it reads the same and does nothing. What is code stays as it is.
 */
export function inertMarkdown(markdownBody: string): string {
  if (!unsafeGeneratedMarkup(markdownBody)) return markdownBody;
  let result = "";
  let from = 0;
  for (const [start, end] of codeRanges(markdownBody)) {
    result += inert(markdownBody.slice(from, start));
    result += markdownBody.slice(start, end);
    from = end;
  }
  return result + inert(markdownBody.slice(from));
}

export function parseKnowledgeDocumentMetadata(markdown: string) {
  try {
    const parsed = matter(markdown);
    const result = Frontmatter.safeParse(parsed.data);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

/**
 * Governed proposal/revision content may be human reviewed, but it cannot
 * manufacture the stronger ATTESTED authority by writing importer-recognized
 * trust fields into Markdown frontmatter. Legacy/admin vault import remains a
 * separate boundary and may still carry pre-existing attestation metadata.
 */
export function validateGovernedTrustBoundary(
  markdown: string,
): ValidationIssue[] {
  let parsed: matter.GrayMatterFile<string>;
  try {
    parsed = matter(markdown);
  } catch {
    // The canonical Markdown validator reports parse failures.
    return [];
  }
  const frontmatter = parsed.data as Record<string, unknown>;
  const authorityFields = [
    "trust_tier",
    "verification_status",
    "status",
  ] as const;
  const escalated = authorityFields.filter((field) =>
    String(frontmatter[field] ?? "")
      .trim()
      .toLowerCase()
      .includes("attested"),
  );
  if (!escalated.length) return [];
  return [
    {
      code: "TRUST_ESCALATION_FORBIDDEN",
      severity: "ERROR",
      message:
        "Governed proposals cannot self-declare ATTESTED trust through " +
        escalated.join(", ") +
        "; attestation must come from an authority outside proposal content.",
    },
  ];
}

export function validateMarkdownDocument(markdown: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  let parsed: matter.GrayMatterFile<string>;
  try {
    parsed = matter(markdown);
  } catch (error) {
    return [
      { code: "FRONTMATTER_PARSE", severity: "ERROR", message: String(error) },
    ];
  }

  const result = Frontmatter.safeParse(parsed.data);
  if (!result.success) {
    for (const issue of result.error.issues) {
      issues.push({
        code: "FRONTMATTER_SCHEMA",
        severity: "ERROR",
        message: `${issue.path.join(".")}: ${issue.message}`,
      });
    }
  }

  const unsafeMarkup = unsafeGeneratedMarkup(parsed.content);
  if (unsafeMarkup) {
    issues.push({
      code: "UNSAFE_ACTIVE_MARKUP",
      severity: "ERROR",
      message:
        "Generated Markdown contains unsafe active markup: " +
        unsafeMarkup +
        ".",
    });
  }

  if (parsed.content.trim().length < 100) {
    issues.push({
      code: "CONTENT_TOO_THIN",
      severity: "WARNING",
      message: "Document body is too small to be substantive.",
    });
  }

  return issues;
}
