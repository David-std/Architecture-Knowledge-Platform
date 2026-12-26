import { withoutClosing } from "../../lib/proposal-text";
import { Fragment, type ReactNode } from "react";
import {
  cellsOf,
  isRule,
  lit,
  readPassage,
  searchTerms,
  type PassagePart,
} from "../../lib/passage";
import { inlineParts } from "../../lib/proposal-text";

/** Text with its own marks, and what was searched marked over it. */
function Words({ text, terms }: { text: string; terms: readonly string[] }) {
  return inlineParts(text).map((part, index) => {
    const words: ReactNode = lit(part.text, terms).map((piece, at) =>
      piece.lit ? <mark key={at}>{piece.text}</mark> : piece.text,
    );
    return part.kind === "code" ? (
      <code key={index}>{words}</code>
    ) : part.kind === "strong" ? (
      <strong key={index}>{words}</strong>
    ) : (
      <Fragment key={index}>{words}</Fragment>
    );
  });
}

type Row = Extract<PassagePart, { kind: "row" }>;

/** A single row reads as facts; several, as the table they come from. */
function TableRows({
  rows,
  columns,
  terms,
  whole = false,
}: {
  rows: readonly Row[];
  columns: readonly string[];
  terms: readonly string[];
  /** The table itself is being read, not a row found in it. */
  whole?: boolean;
}) {
  if (!whole && rows.length === 1 && columns.length)
    return (
      <dl className="passage-facts">
        {rows[0]!.cells.map((cell, index) =>
          cell ? (
            <div
              key={index}
              className={cell.length > 60 ? "is-long" : undefined}
            >
              <dt>{columns[index]}</dt>
              <dd>
                <Words text={cell} terms={terms} />
              </dd>
            </div>
          ) : null,
        )}
      </dl>
    );
  return (
    <div className="passage-table">
      <table>
        {columns.length ? (
          <thead>
            <tr>
              {columns.map((column, index) => (
                <th key={index}>{column}</th>
              ))}
            </tr>
          </thead>
        ) : null}
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {row.cells.map((cell, at) => (
                <td key={at}>
                  <Words text={cell} terms={terms} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A table written with bars, as a table; its first row names the columns. */
export function PipeTable({ text }: { text: string }) {
  const rows = text.split("\n").map(cellsOf);
  const headed = rows[1] ? isRule(rows[1]) : false;
  return (
    <TableRows
      rows={rows
        .slice(headed ? 2 : 0)
        .filter((cells) => !isRule(cells))
        .map((cells) => ({ kind: "row", cells }))}
      columns={headed ? rows[0]! : []}
      terms={[]}
      whole
    />
  );
}

/** A passage that was found, with the shape it has in its document. */
export function Passage({
  excerpt,
  title,
  headingPath,
  query,
}: {
  excerpt: string;
  title: string;
  headingPath?: readonly string[] | undefined;
  query: string;
}) {
  const terms = searchTerms(query);
  const { parts, columns, before, after } = readPassage(
    withoutClosing(excerpt),
    {
      title,
      ...(headingPath ? { headingPath } : {}),
      query,
    },
  );
  const shown: ReactNode[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]!;
    if (part.kind === "row" || part.kind === "item") {
      const group = [part] as PassagePart[];
      while (parts[index + 1]?.kind === part.kind)
        group.push(parts[(index += 1)]!);
      shown.push(
        part.kind === "row" ? (
          <TableRows
            key={index}
            rows={group as Row[]}
            columns={columns}
            terms={terms}
          />
        ) : (
          <ul key={index}>
            {(group as Array<Extract<PassagePart, { kind: "item" }>>).map(
              (item, at) => (
                <li
                  key={at}
                  data-mark={item.mark || undefined}
                  style={
                    item.depth
                      ? { marginLeft: `${item.depth * 1.25}rem` }
                      : undefined
                  }
                >
                  <Words text={item.text} terms={terms} />
                </li>
              ),
            )}
          </ul>
        ),
      );
    } else if (part.kind === "code")
      shown.push(<pre key={index}>{part.text}</pre>);
    else
      shown.push(
        <p
          key={index}
          className={part.kind === "heading" ? "is-head" : undefined}
        >
          <Words text={part.text} terms={terms} />
        </p>,
      );
  }
  return (
    <div
      className="found-text"
      data-before={before || undefined}
      data-after={after || undefined}
    >
      {shown}
    </div>
  );
}
