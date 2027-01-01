/** One conversation of a file that has many, as a file of its own. */
export interface OneOfMany {
  title: string;
  text: string;
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/**
 * The conversations of an export of many, by their title. They are told apart
 * here, so that only the chosen one leaves the computer. Empty for a file with
 * a single one, or that is something else.
 */
export function severalIn(text: string): OneOfMany[] {
  let whole: unknown;
  try {
    whole = JSON.parse(text.replace(/^\uFEFF/u, ""));
  } catch {
    return [];
  }
  if (!Array.isArray(whole)) return [];
  const found = whole.flatMap((each, index) => {
    const one = record(each);
    if (!one || !(one.messages ?? one.chat_messages ?? one.mapping)) return [];
    const title = [one.title, one.name].find(
      (name): name is string => typeof name === "string" && !!name.trim(),
    );
    return [
      { title: title?.trim() ?? `${index + 1}`, text: JSON.stringify(one) },
    ];
  });
  return found.length > 1 ? found : [];
}
