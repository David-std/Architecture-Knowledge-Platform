/**
 * A field of a form as it was written. A browser sends every line end as that
 * of Windows, whatever the text had, and a document would be kept with both.
 */
export const formText = (form: FormData, name: string): string =>
  asWritten(String(form.get(name) ?? ""));

export const formTexts = (form: FormData, name: string): string[] =>
  form.getAll(name).map((value) => asWritten(String(value)));

const asWritten = (text: string) => text.replace(/\r\n?/gu, "\n");
