import { t } from "../../lib/i18n";
import type { ReactNode } from "react";
import { Drawer } from "../components/drawer";
import { Facts } from "../components/ui";

/** Identifiers, versions and logs of a page, in one sheet at the side. */
export function Records({
  summary = t("Detalles técnicos"),
  id,
  children,
}: {
  summary?: string;
  id?: string;
  children: ReactNode;
}) {
  return (
    <div className="records" id={id}>
      <Drawer label={summary}>{children}</Drawer>
    </div>
  );
}

/** One group of a record; entries without a value are left out. */
export function Record({
  title,
  items = [],
  children,
}: {
  title: string;
  items?: Array<[label: string, value: string | null | undefined]>;
  children?: ReactNode;
}) {
  const present = items.filter((item): item is [string, string] =>
    Boolean(item[1]),
  );
  if (!present.length && !children) return null;
  return (
    <section className="drawer-group">
      <h3>{title}</h3>
      {children}
      {present.length ? <Facts items={present} /> : null}
    </section>
  );
}
