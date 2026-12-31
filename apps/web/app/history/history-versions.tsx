import { withoutMarks } from "../../lib/without-marks";
import Link from "next/link";
import { akpOptional } from "../../lib/api";
import { plainTitle, type HistoryEntry } from "../../lib/history";
import { t } from "../../lib/i18n";
import { dateTimeLabel } from "../../lib/labels";
import { Icon } from "../components/icons";

/** What an entry said before each time it was written again. */
export async function HistoryVersions({
  entry,
  back,
}: {
  entry: HistoryEntry;
  back: string;
}) {
  const versions =
    (
      await akpOptional<{
        versions: Array<{
          version: number;
          title: string;
          content: HistoryEntry["content"];
          replacedAt: string;
        }>;
      }>(`/v1/history/${encodeURIComponent(entry.id)}/versions`)
    )?.versions ?? [];
  return (
    <section className="split-view" aria-labelledby="versions-title">
      <Link href={back}>
        <Icon name="back" size={16} />
        {plainTitle(entry.title)}
      </Link>
      <h2 id="versions-title">{t("Qué decía antes")}</h2>
      <ol className="history-versions">
        {versions.map(({ version, title, content, replacedAt }) => (
          <li key={version}>
            <h3>{plainTitle(title)}</h3>
            <p className="muted">{t`Hasta el ${dateTimeLabel(replacedAt)}`}</p>
            {(
              [
                [t("Qué se pidió"), content.asked],
                [t("Qué se hizo"), content.done],
                [t("Resultados"), content.results],
                [t("Queda pendiente"), content.pending],
              ] as const
            ).map(([name, text]) =>
              text ? (
                <div key={name}>
                  <h4>{name}</h4>
                  <p className="keeps-lines">{withoutMarks(text)}</p>
                </div>
              ) : null,
            )}
            {content.decisions.length ? (
              <>
                <h4>{t("Decisiones")}</h4>
                <ul>
                  {content.decisions.map(({ decision, why }, index) => (
                    <li key={index}>
                      <strong>{decision}</strong> {why}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
