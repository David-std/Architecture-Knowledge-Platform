import { localized, t } from "../../lib/i18n";

/**
 * A document written with the form: what a person fills in, and the Markdown
 * the base keeps. The form reads its own Markdown back, so there is one text.
 */
export const KINDS = localized(
  () =>
    ({
      rule: { label: t("Regla"), layer: "rules" },
      decision: { label: t("Decisión"), layer: "decisions" },
      concept: { label: t("Concepto"), layer: "concepts" },
      workflow: { label: t("Proceso"), layer: "workflows" },
    }) as const,
);
export type Kind = keyof typeof KINDS;

export interface DocumentParts {
  title: string;
  kind: Kind;
  body: string;
  basis: string;
}

const BASIS = "\n\n## En qué se apoya\n\n";

/** "Reintentos en cola" → "reintentos-en-cola". */
export function slug(title: string): string {
  return title
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 60)
    .replace(/-+$/u, "");
}

export function documentPath({ title, kind }: DocumentParts): string {
  return `20-knowledge/${KINDS[kind].layer}/${slug(title) || "sin-titulo"}.md`;
}

export function composeDocument(parts: DocumentParts): string {
  const { title, kind, body, basis } = parts;
  const id = [kind, slug(title) || "sin-titulo"].join("-").toUpperCase();
  return (
    `---\nid: ${id}\ntype: ${kind}\ntitle: ${JSON.stringify(title)}\n` +
    `status: ACTIVE\nknowledge_layer: ${KINDS[kind].layer}\n---\n\n` +
    `# ${title}\n\n${body}${basis ? `${BASIS}${basis}` : ""}\n`
  );
}

/** The parts of a document the form wrote, or null for any other text. */
export function documentParts(content: string): DocumentParts | null {
  const front =
    /^---\nid: [^\n]*\ntype: (\w+)\ntitle: ("[^\n]*")\n[\s\S]*?\n---\n\n# [^\n]*\n\n/u.exec(
      content,
    );
  const kind = front?.[1];
  if (!front || !kind || !Object.hasOwn(KINDS, kind)) return null;
  try {
    const rest = content.slice(front[0].length).replace(/\n$/u, "");
    const at = rest.lastIndexOf(BASIS);
    const parts: DocumentParts = {
      title: JSON.parse(front[2]!) as string,
      kind: kind as Kind,
      body: at < 0 ? rest : rest.slice(0, at),
      basis: at < 0 ? "" : rest.slice(at + BASIS.length),
    };
    // Anything the form would not write back the same is not its own.
    return composeDocument(parts) === content ? parts : null;
  } catch {
    return null;
  }
}

const EMPTY: DocumentParts = { title: "", kind: "rule", body: "", basis: "" };
export const TEMPLATE_PATH = documentPath(EMPTY);
export const templateDocument = (): string => composeDocument(EMPTY);
