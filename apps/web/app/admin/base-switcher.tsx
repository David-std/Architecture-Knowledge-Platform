import { t } from "../../lib/i18n";
import Link from "next/link";

export interface Base {
  id: string;
  name: string;
}

/** Which knowledge base the page is about, with links to the others. */
export function BaseSwitcher({
  bases,
  selected,
  path,
}: {
  bases: readonly Base[];
  selected: Base;
  path: string;
}) {
  if (bases.length < 2)
    return (
      <span>
        {t("Base: ")}
        {selected.name}
      </span>
    );
  return (
    <nav className="base-switcher" aria-label={t("Base de conocimiento")}>
      {bases.map((base) => (
        <Link
          key={base.id}
          href={`${path}?vaultId=${base.id}`}
          aria-current={base.id === selected.id ? "page" : undefined}
        >
          {base.name}
        </Link>
      ))}
    </nav>
  );
}

export const NO_BASES = () =>
  t(
    "Tu cuenta no puede ver ninguna base de conocimiento. Pide acceso a quien administra el equipo.",
  );
