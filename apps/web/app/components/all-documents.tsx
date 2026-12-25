import Link from "next/link";
import { t } from "../../lib/i18n";

/** The way from the few documents a page shows to all of the base. */
export const AllDocuments = ({
  base,
  total,
}: {
  base: string;
  total: number;
}) => (
  <p className="all-documents">
    <Link
      className="button"
      href={`/knowledge-bases/${encodeURIComponent(base)}`}
    >
      {total === 1
        ? t("Abrir la base")
        : t`Ver los ${total} documentos de la base`}
    </Link>
  </p>
);
