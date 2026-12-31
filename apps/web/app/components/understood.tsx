import type { UnderstoodQuery } from "../../lib/search-words";
import Link from "next/link";
import { t } from "../../lib/i18n";

/**
 * What was searched when it is not letter by letter what was written, with
 * the way back to it, and another question that may have been meant.
 */
export function Understood({
  understood,
  exactly,
  instead,
}: {
  understood: UnderstoodQuery | undefined;
  /** Where the words are searched just as they were written. */
  exactly: string;
  /** Where another question is searched. */
  instead: (query: string) => string;
}) {
  if (!understood) return null;
  const { asked, query, corrections, suggestion } = understood;
  return (
    <div className="understood" role="status">
      {corrections.length ? (
        <p>
          {t("Resultados de")} <strong>{query}</strong>.{" "}
          <Link href={exactly}>{t`Buscar tal cual: ${asked}`}</Link>
        </p>
      ) : null}
      {suggestion ? (
        <p>
          {t("Quizá quisiste decir")}{" "}
          <Link href={instead(suggestion.query)}>{suggestion.query}</Link>
        </p>
      ) : null}
    </div>
  );
}
