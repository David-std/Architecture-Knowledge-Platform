/** The starting text of a new document and what is still left to fill in. */
export const TEMPLATE_ID = "ESCRIBE-UN-CODIGO";
export const TEMPLATE_TITLE = "Escribe aquí el título";
export const TEMPLATE_PATH = "20-knowledge/rules/nueva-regla.md";
export const TEMPLATE_TEXT = "Escribe aquí el contenido.";

export function templateDocument(): string {
  return [
    "---",
    `id: ${TEMPLATE_ID}`,
    "type: rule",
    `title: ${TEMPLATE_TITLE}`,
    "status: ACTIVE",
    "knowledge_layer: rules",
    "---",
    "",
    `# ${TEMPLATE_TITLE}`,
    "",
    TEMPLATE_TEXT,
    "",
    "## En qué se apoya",
    "",
    "Indica la fuente, la decisión o el hecho que lo respalda.",
    "",
  ].join("\n");
}

/** The parts of the starting text that nobody has replaced yet. */
export function unfilledParts(content: string): string[] {
  return [
    ...(content.includes(TEMPLATE_ID) ? ["el código (id)"] : []),
    ...(content.includes(TEMPLATE_TITLE) ? ["el título"] : []),
    ...(content.includes(TEMPLATE_TEXT) ? ["el contenido"] : []),
  ];
}
