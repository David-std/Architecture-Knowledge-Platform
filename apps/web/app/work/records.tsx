import type { ReactNode } from "react";
import { CopyValue } from "../components/copy-value";

/**
 * Identifiers, versions and logs of a page, kept in one disclosure so that
 * looking something up means opening one thing.
 */
export function Records({
  summary = "Registro y datos técnicos",
  id,
  children,
}: {
  summary?: string;
  id?: string;
  children: ReactNode;
}) {
  return (
    <details className="records" id={id}>
      <summary>{summary}</summary>
      <div className="records-body">{children}</div>
    </details>
  );
}

/** One group of a record; entries without a value are left out. */
export function Record({
  title,
  items = [],
  wide = false,
  children,
}: {
  title: string;
  items?: Array<[label: string, value: string | null | undefined]>;
  wide?: boolean;
  children?: ReactNode;
}) {
  const present = items.filter((item): item is [string, string] =>
    Boolean(item[1]),
  );
  if (!present.length && !children) return null;
  return (
    <section className={wide ? "is-wide" : undefined}>
      <h3>{title}</h3>
      {children}
      {present.length ? (
        <dl>
          {present.map(([label, value], index) => (
            <div key={`${label}-${index}`}>
              <dt>{label}</dt>
              <dd>
                <CopyValue value={value} label={label} />
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  );
}
