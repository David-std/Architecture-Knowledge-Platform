import { withoutMarks } from "../../lib/without-marks";
import Link from "next/link";
import { akpOptional } from "../../lib/api";
import {
  HISTORY_ERRORS,
  plainTitle,
  proposalOf,
  type HistoryEntry,
} from "../../lib/history";
import { t } from "../../lib/i18n";
import { Icon } from "../components/icons";
import { Notice } from "../components/ui";
import { ProposeForm } from "./propose-form";
import { VerdictFields } from "./verdict";

/**
 * Takes decisions to review: which ones, and how they stand beside what is
 * already approved. The server says what there is to compare with.
 */
export async function ProposeView({
  entry,
  policy,
}: {
  entry: HistoryEntry;
  /** The approved decision that is to become a policy. */
  policy: number | null;
}) {
  const { decisions } = entry.content;
  const chosen =
    policy === null
      ? decisions.flatMap((_, index) =>
          proposalOf(entry, index, "decision") ? [] : [index],
        )
      : [policy];
  const back = `/history?ver=${entry.id}`;
  const answer = await akpOptional<{
    related: Array<{ documentId: string; title: string; excerpt: string }>;
  }>(
    `/v1/history/${encodeURIComponent(entry.id)}/related?${new URLSearchParams(
      chosen.map((one) => ["decisions", String(one)]),
    )}`,
  ).catch(() => null);
  const related = await Promise.all(
    (answer?.related ?? []).map(async (one) => ({
      ...one,
      body:
        (
          await akpOptional<{ body?: string }>(
            `/v1/documents/${encodeURIComponent(one.documentId)}`,
          )
        )?.body?.trim() ?? "",
    })),
  );
  return (
    <main className="history-propose">
      <header>
        <Link href={back}>
          <Icon name="back" size={16} />
          {plainTitle(entry.title)}
        </Link>
        <h1>
          {policy === null
            ? t("Llevar a revisión")
            : t("Proponer como política")}
        </h1>
      </header>
      {answer ? (
        <ProposeForm>
          <input type="hidden" name="id" value={entry.id} />
          <input
            type="hidden"
            name="kind"
            value={policy === null ? "decision" : "policy"}
          />
          <section aria-labelledby="propose-which">
            <h2 id="propose-which">{t("Qué va en la propuesta")}</h2>
            <ul className="history-choose">
              {chosen.map((index) => (
                <li key={index}>
                  <label>
                    <input
                      type="checkbox"
                      name="decision"
                      value={index}
                      defaultChecked
                    />
                    <span>{decisions[index]!.decision}</span>
                  </label>
                </li>
              ))}
            </ul>
          </section>
          {related.length ? (
            <section aria-labelledby="propose-beside">
              <h2 id="propose-beside">{t("Qué pasa con lo ya aprobado")}</h2>
              <ul className="history-beside">
                {related.map(({ documentId, title, excerpt, body }) => (
                  <li key={documentId}>
                    <h3>
                      <Link href={`/documents/${documentId}`} target="_blank">
                        {title}
                      </Link>
                    </h3>
                    <p>{withoutMarks(excerpt).slice(0, 260)}</p>
                    <VerdictFields
                      documentId={documentId}
                      title={title}
                      body={body}
                    />
                  </li>
                ))}
              </ul>
            </section>
          ) : (
            <p className="muted">
              {t("No hay nada aprobado que hable de lo mismo")}
            </p>
          )}
          <div className="form-actions">
            <button type="submit" className="button-primary">
              {t("Enviar a revisión")}
            </button>
            <Link className="button" href={back}>
              {t("Cancelar")}
            </Link>
          </div>
        </ProposeForm>
      ) : (
        <Notice
          tone="critical"
          title={HISTORY_ERRORS.HISTORY_COMPARISON_UNAVAILABLE!}
        />
      )}
    </main>
  );
}
