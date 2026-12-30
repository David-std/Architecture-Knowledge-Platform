/** Characters that no text carries; a tab or a new line is not one of them. */
const NOT_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u;

/**
 * Text a person or an agent writes in paragraphs: trimmed, with the line ends
 * of a browser made plain, or null when it is empty, or not text.
 */
export function proseText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\r\n?/gu, "\n").trim();
  return !text || NOT_TEXT.test(text) ? null : text;
}
