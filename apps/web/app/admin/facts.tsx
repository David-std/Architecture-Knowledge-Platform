import { CopyValue } from "../components/copy-value";

/** Identifiers and codes, complete and copyable, already in an open detail. */
export function Facts({
  items,
}: {
  items: Array<[label: string, value: string | null | undefined]>;
}) {
  return (
    <dl className="facts">
      {items
        .filter((item): item is [string, string] => Boolean(item[1]))
        .map(([label, value]) => (
          <div key={label} style={{ display: "contents" }}>
            <dt>{label}</dt>
            <dd>
              <CopyValue value={value} label={label} />
            </dd>
          </div>
        ))}
    </dl>
  );
}
