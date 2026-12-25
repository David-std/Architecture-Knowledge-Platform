import { stringify } from "yaml";
import { CliError, usage } from "./errors.js";

export const FORMATS = ["table", "json", "yaml", "csv", "value"] as const;
export type Format = (typeof FORMATS)[number];

export interface Column {
  /** Path inside each row: "impact_manifest.summary". */
  field: string;
  title: string;
}

export interface Shape {
  /** Where the rows are in the answer, when it is a list. */
  rows?: string;
  columns?: readonly Column[];
  /** Find the rows and columns in the answer itself. */
  guess?: boolean;
  /** Text for a person, when a table says it badly. */
  text?: (value: never) => string;
}

export interface OutputOptions {
  format?: string | undefined;
  fields?: string | undefined;
  filter?: string | undefined;
  sortBy?: string | undefined;
  limit?: number | undefined;
}

export function at(value: unknown, path: string): unknown {
  let current = value;
  for (const key of path.split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    current = Object.hasOwn(current, key)
      ? (current as Record<string, unknown>)[key]
      : undefined;
  }
  return current;
}

const inWords = (value: unknown): string =>
  value === null || value === undefined
    ? ""
    : Array.isArray(value)
      ? value.map(inWords).join(", ")
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);

/** "status=PENDING,title~retries": every condition has to hold. */
export function matcher(filter: string): (row: unknown) => boolean {
  const conditions = filter
    .split(",")
    .map((text) => text.trim())
    .filter(Boolean)
    .map((text) => {
      const parts = /^([\w.]+)\s*(!=|=|~)\s*(.*)$/u.exec(text);
      if (!parts)
        throw usage(
          `The filter ${JSON.stringify(text)} is not understood.`,
          "Write field=value, field!=value or field~part, separated by commas.",
        );
      return { field: parts[1]!, operator: parts[2]!, value: parts[3]! };
    });
  return (row) =>
    conditions.every(({ field, operator, value }) => {
      const actual = inWords(at(row, field)).toLocaleLowerCase();
      const wanted = value.toLocaleLowerCase();
      return operator === "="
        ? actual === wanted
        : operator === "!="
          ? actual !== wanted
          : actual.includes(wanted);
    });
}

/** Control characters of what others wrote never reach the terminal. */
export const printable = (text: string): string =>
  text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu, "");

function table(
  rows: readonly unknown[],
  columns: readonly Column[],
  width: number,
): string {
  if (!rows.length) return "Nothing to show.";
  const cells = rows.map((row) =>
    columns.map(({ field }) =>
      printable(inWords(at(row, field))).replace(/\s+/gu, " "),
    ),
  );
  const widths = columns.map(({ title }, index) =>
    Math.max(title.length, ...cells.map((row) => row[index]!.length)),
  );
  // The widest column gives way until the row fits the terminal.
  const room = Math.max(width - 2 * (columns.length - 1), columns.length * 8);
  while (widths.reduce((sum, value) => sum + value, 0) > room) {
    const widest = widths.indexOf(Math.max(...widths));
    if (widths[widest]! <= 8) break;
    widths[widest]! -= 1;
  }
  const line = (values: readonly string[]) =>
    values
      .map((value, index) => {
        const size = widths[index]!;
        const text =
          value.length > size ? `${value.slice(0, size - 1)}…` : value;
        return index === values.length - 1 ? text : text.padEnd(size);
      })
      .join("  ")
      .trimEnd();
  return [
    line(columns.map(({ title }) => title.toUpperCase())),
    ...cells.map(line),
  ].join("\n");
}

const csvCell = (text: string) => {
  // A spreadsheet must not run what someone wrote in a title.
  const safe = /^[=+\-@\t\r]/u.test(text) ? `'${text}` : text;
  return /[",\n\r]/u.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

const FIRST = ["name", "title", "status", "state", "kind", "type"];

/** The only list of an answer, with the columns that say most in a table. */
export function guessShape(value: unknown): Shape {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const lists = Object.entries(value).filter(
    ([, entry]) =>
      Array.isArray(entry) &&
      entry.every((row) => row && typeof row === "object"),
  );
  if (lists.length !== 1) return {};
  const [rows, entries] = lists[0] as [string, Array<Record<string, unknown>>];
  const plain = [
    ...new Set(
      entries.slice(0, 20).flatMap((row) =>
        Object.entries(row)
          .filter(([, cell]) => cell !== null && typeof cell !== "object")
          .map(([key]) => key),
      ),
    ),
  ];
  const place = (key: string) =>
    key === "id"
      ? 98
      : FIRST.some((word) => key.toLowerCase().endsWith(word))
        ? FIRST.findIndex((word) => key.toLowerCase().endsWith(word))
        : 50;
  const columns = plain
    .sort((left, right) => place(left) - place(right))
    .slice(0, 5);
  if (plain.includes("id") && !columns.includes("id"))
    columns[columns.length - 1] = "id";
  return {
    rows,
    columns: columns.map((field) => ({
      field,
      title: field.replace(/([a-z])([A-Z])/gu, "$1 $2").replaceAll("_", " "),
    })),
  };
}

/** What a command prints for its answer. */
export function render(
  value: unknown,
  shape: Shape,
  options: OutputOptions,
  terminal: { interactive: boolean; width: number },
): string {
  // What was written to be read is read as it is, by a program too.
  if (typeof value === "string" && !options.format) return value;
  const format = (options.format ??
    (terminal.interactive ? "table" : "json")) as Format;
  if (!FORMATS.includes(format))
    throw usage(
      `There is no format called ${format}.`,
      `Use ${FORMATS.join(", ")}.`,
    );
  if (shape.guess) shape = guessShape(value);
  const list = shape.rows !== undefined ? at(value, shape.rows) : value;
  const columns = options.fields
    ? options.fields
        .split(",")
        .map((field) => field.trim())
        .filter(Boolean)
        .map((field) => ({ field, title: field }))
    : shape.columns;
  let shown: unknown = value;
  if (Array.isArray(list)) {
    let rows: unknown[] = list;
    if (options.filter) rows = rows.filter(matcher(options.filter));
    if (options.sortBy) {
      const descending = options.sortBy.startsWith("-");
      const field = options.sortBy.replace(/^-/u, "");
      rows = [...rows].sort(
        (left, right) =>
          inWords(at(left, field)).localeCompare(
            inWords(at(right, field)),
            undefined,
            { numeric: true },
          ) * (descending ? -1 : 1),
      );
    }
    if (options.limit !== undefined) rows = rows.slice(0, options.limit);
    const narrowed = options.fields
      ? rows.map((row) =>
          Object.fromEntries(
            columns!.map(({ field }) => [field, at(row, field) ?? null]),
          ),
        )
      : rows;
    shown =
      shape.rows !== undefined && !options.fields
        ? { ...(value as object), [shape.rows]: narrowed }
        : narrowed;
    if (format === "table" && columns)
      return table(rows, columns, terminal.width);
    if (format === "csv" || format === "value") {
      if (!columns)
        throw usage("Say which fields to print.", "Use --fields id,name.");
      const lines = rows.map((row) =>
        columns.map(({ field }) => printable(inWords(at(row, field)))),
      );
      return format === "value"
        ? lines
            .map((line) =>
              line.map((cell) => cell.replace(/[\t\r\n]+/gu, " ")).join("\t"),
            )
            .join("\n")
        : [columns.map(({ field }) => field), ...lines]
            .map((line) => line.map(csvCell).join(","))
            .join("\n");
    }
  } else if (options.fields) {
    if (format === "value")
      return columns!
        .map(({ field }) => printable(inWords(at(value, field))))
        .join("\t");
    shown = Object.fromEntries(
      columns!.map(({ field }) => [field, at(value, field) ?? null]),
    );
  } else if (format === "value" || format === "csv") {
    throw usage("Say which fields to print.", "Use --fields id,name.");
  }
  if (format === "json") return JSON.stringify(shown, null, 2);
  if (format === "table" && shape.text && !options.fields)
    return printable(shape.text(value as never));
  return printable(stringify(shown, { lineWidth: 0 })).trimEnd();
}

/** The same failure for a person and, when nobody is looking, for a program. */
export function renderError(
  error: unknown,
  structured: boolean,
): { text: string; exitCode: number } {
  const known =
    error instanceof CliError
      ? error
      : new CliError({
          code: "FAILED",
          message: error instanceof Error ? error.message : String(error),
        });
  if (structured)
    return {
      exitCode: known.exitCode,
      text: JSON.stringify({
        error: {
          code: known.code,
          message: known.message,
          ...(known.hint ? { hint: known.hint } : {}),
          ...(known.status ? { status: known.status } : {}),
          exitCode: known.exitCode,
          ...(known.details ? { details: known.details } : {}),
        },
      }),
    };
  return {
    exitCode: known.exitCode,
    text: `Error: ${known.message}${known.hint ? `\n  ${known.hint}` : ""}\n  (${known.code})`,
  };
}
