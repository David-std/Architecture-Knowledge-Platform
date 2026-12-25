import Link from "next/link";
import { t } from "../../lib/i18n";

/** Says that a list is of one base only, and the way to all of them. */
export const OfBase = ({
  name,
  all,
  href,
}: {
  /** The base in use; nothing is said without one. */
  name: string | undefined;
  /** The list now has every base. */
  all: boolean;
  /** This page, with what else its address says. */
  href: string;
}) => {
  if (!name) return null;
  const more = href.includes("?") ? "&" : "?";
  return all ? (
    <p className="of-base">
      {t("De todas las bases.")} <Link href={href}>{t`Ver solo ${name}`}</Link>
    </p>
  ) : (
    <p className="of-base">
      {t`De ${name}.`}{" "}
      <Link href={`${href}${more}bases=todas`}>{t("Ver todas las bases")}</Link>
    </p>
  );
};
