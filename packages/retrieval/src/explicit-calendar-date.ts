/** Exact calendar-day corroboration for natural-language questions.
 *
 * Does NOT infer what a date means or authorize an answer. It only denies
 * deterministic evidence when a question names a fully specified calendar
 * day and original visible SOURCE has no matching fully specified day.
 *
 * Uses ICU/Intl standard month names (English and Spanish), not a
 * document-specific synonym list or benchmark labels.
 */
const calendarMonths = new Map<string, number>();
for (const locale of ["en-US", "es-ES"]) {
  for (let month = 1; month <= 12; month++) {
    const name = new Intl.DateTimeFormat(locale, {
      month: "long",
      timeZone: "UTC",
    })
      .format(new Date(Date.UTC(2024, month - 1, 15)))
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase();
    if (calendarMonths.has(name) && calendarMonths.get(name) !== month)
      throw new Error("NON_UNIQUE_CALENDAR_MONTH");
    calendarMonths.set(name, month);
  }
}
function normalize(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase("en-US");
}
function escapePattern(s: string): string {
  return s.replace(/[.*+?^$()|[\]{}\\]/gu, "\\$&");
}
const months = [...calendarMonths.keys()]
  .sort((a, b) => b.length - a.length)
  .map(escapePattern)
  .join("|");
const monthFirst = new RegExp(
  "(?<![\\p{L}\\p{N}])(" +
    months +
    ")\\s+(\\d{1,2}),?\\s+((?:19|20)\\d{2})(?![\\p{L}\\p{N}])",
  "gu",
);
const dayFirst = new RegExp(
  "(?<![\\p{L}\\p{N}])(\\d{1,2})\\s+(?:de\\s+)?(" +
    months +
    ")\\s+(?:de\\s+)?((?:19|20)\\d{2})(?![\\p{L}\\p{N}])",
  "gu",
);
const iso =
  /(?<![\p{L}\p{N}])((?:19|20)\d{2})-(0?[1-9]|1[0-2])-(0?[1-9]|[12]\d|3[01])(?![\p{L}\p{N}])/gu;
const numericDMY =
  /(?<![\p{L}\p{N}])(0?[1-9]|[12]\d|3[01])\/(0?[1-9]|1[0-2])\/((?:19|20)\d{2})(?![\p{L}\p{N}])/gu;

function validDate(year: number, month: number, day: number): string | null {
  if (
    !Number.isSafeInteger(year) ||
    !Number.isSafeInteger(month) ||
    !Number.isSafeInteger(day) ||
    year < 1900 ||
    year > 2099 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  )
    return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() + 1 !== month ||
    d.getUTCDate() !== day
  )
    return null;
  return [
    String(year).padStart(4, "0"),
    String(month).padStart(2, "0"),
    String(day).padStart(2, "0"),
  ].join("-");
}

/** Exact, fully specified ISO/numeric DMY/named dates only; no year guessing. */
export function explicitFullCalendarDateKeys(value: string): string[] {
  const source = normalize(value),
    result = new Set<string>();
  for (const m of source.matchAll(iso)) {
    const value = validDate(Number(m[1]), Number(m[2]), Number(m[3]));
    if (value) result.add(value);
  }
  for (const m of source.matchAll(numericDMY)) {
    const value = validDate(Number(m[3]), Number(m[2]), Number(m[1]));
    if (value) result.add(value);
  }
  for (const m of source.matchAll(monthFirst)) {
    const month = calendarMonths.get(m[1]!);
    if (month === undefined) continue;
    const value = validDate(Number(m[3]), month, Number(m[2]));
    if (value) result.add(value);
  }
  for (const m of source.matchAll(dayFirst)) {
    const month = calendarMonths.get(m[2]!);
    if (month === undefined) continue;
    const value = validDate(Number(m[3]), month, Number(m[1]));
    if (value) result.add(value);
  }
  return [...result].sort();
}

/** An exact date is necessary, never sufficient evidence for an answer. */
export function explicitFullCalendarDateBindingsMatch(
  question: string,
  visibleSourcePassage: string,
): boolean {
  const requested = explicitFullCalendarDateKeys(question);
  if (requested.length === 0) return true;
  const inSource = new Set(explicitFullCalendarDateKeys(visibleSourcePassage));
  return requested.every((day) => inSource.has(day));
}
