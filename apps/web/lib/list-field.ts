/** Adds one answer, or several pasted as lines; repeats and blanks are left out. */
export function addToList(items: readonly string[], text: string): string[] {
  const next = [...items];
  for (const line of text.split(/\r?\n/u)) {
    const value = line.trim();
    if (value && !next.includes(value)) next.push(value);
  }
  return next;
}
