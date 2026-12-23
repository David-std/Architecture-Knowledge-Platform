import { localized, t } from "./i18n";
/** Calendar days as "2026-12-22", with no time zone to shift them. */
const DAY = 86_400_000;
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
const time = (day: string) => Date.parse(`${day}T00:00:00Z`);

export const MONTHS = localized(
  () =>
    [
      t("enero"),
      t("febrero"),
      t("marzo"),
      t("abril"),
      t("mayo"),
      t("junio"),
      t("julio"),
      t("agosto"),
      t("septiembre"),
      t("octubre"),
      t("noviembre"),
      t("diciembre"),
    ] as const,
);

export const addDays = (day: string, days: number): string =>
  iso(time(day) + days * DAY);

/** The same day in another month, or its last day when it is shorter. */
export function addMonths(day: string, months: number): string {
  const from = new Date(time(day));
  const first = Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + months, 1);
  const target = new Date(first);
  const last = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  return iso(first + (Math.min(from.getUTCDate(), last) - 1) * DAY);
}

/** The weeks of a day's month, Monday first; other months' days are null. */
export function monthWeeks(day: string): Array<Array<string | null>> {
  const month = day.slice(0, 7);
  const first = `${month}-01`;
  const lead = (new Date(time(first)).getUTCDay() + 6) % 7;
  const weeks: Array<Array<string | null>> = [];
  for (let at = addDays(first, -lead); ; at = addDays(at, 7)) {
    if (weeks.length && at.slice(0, 7) !== month) return weeks;
    weeks.push(
      Array.from({ length: 7 }, (_, index) => {
        const cell = addDays(at, index);
        return cell.slice(0, 7) === month ? cell : null;
      }),
    );
  }
}

/** "22 dic 2026"; anything that is not a calendar day stays as written. */
export function dayLabel(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?/u.exec(value);
  const month = match && MONTHS[Number(match[2]) - 1];
  if (!match || !month) return value;
  const clock =
    match[4] && !/T00:00(?::00(?:\.0+)?)?Z?$/u.test(value)
      ? `, ${match[4]}`
      : "";
  return `${Number(match[3])} ${month.slice(0, 3)} ${match[1]}${clock}`;
}

/** A chosen day as it is sent: itself, or the instant it starts or ends. */
export function instant(value: string, time?: "start" | "end"): string {
  if (!time || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return value;
  return `${value}T${time === "start" ? "00:00:00" : "23:59:59"}Z`;
}
