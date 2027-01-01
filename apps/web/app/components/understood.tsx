import { meantOnes, type UnderstoodQuery } from "../../lib/search-words";
import Link from "next/link";
import { Fragment } from "react";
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
  const { asked, query, corrections } = understood;
  const meant = meantOnes(understood);
  return (
    <div className="understood" role="status">
      {corrections.length ? (
        <p>
          {t("Resultados de")} <strong>{query}</strong>.{" "}
          <Link href={exactly}>{t`Buscar tal cual: ${asked}`}</Link>
        </p>
      ) : null}
      {meant.length ? (
        <p>
          {t("Quizá quisiste decir")}{" "}
          {meant.map((other, index) => (
            <Fragment key={other}>
              {index ? " · " : null}
              <Link href={instead(other)}>{other}</Link>
            </Fragment>
          ))}
        </p>
      ) : null}
    </div>
  );
}
