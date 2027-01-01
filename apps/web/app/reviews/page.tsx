import { can } from "../../lib/can";
import { IfMay } from "../components/if-may";
import { t } from "../../lib/i18n";
import { PageImage } from "../components/page-image";
import Link from "next/link";
import { ConfirmSubmit } from "../components/confirm-submit";
import { Field } from "../components/field";
import { APPROVAL_REFUSALS } from "../../lib/team-policies";
import { approveSeveral } from "./actions";
import {
  Authority,
  Empty,
  Notice,
  PageHeader,
  Status,
  type Tone,
} from "../components/ui";
import { akp, akpVaults } from "../../lib/api";
import { OfBase } from "../components/of-base";
import { codeLabel, dateTimeLabel, timeAgo } from "../../lib/labels";
import { REVIEW_GROUPS, reviewGroup } from "../../lib/review-groups";
import { describeReview } from "../../lib/review-title";
import { ProposalExcerpt } from "./excerpt";
import { WarningMarks } from "./warnings";

type ReviewRow = {
  id: string;
  status: string;
  author_name?: string | null;
  vault_name?: string | null;
  impact_manifest: Record<string, unknown>;
  validation_report?: unknown;
  created_at: string;
  updated_at?: string | null;
  decision_at?: string | null;
  decision_reason?: string | null;
};

const TONES: Record<string, Tone> = {
  CHANGES_REQUESTED: "attention",
  REJECTED: "critical",
};

function State({ status }: { status: string }) {
  if (status === "APPROVED") return <Authority kind="approved" />;
  if (status === "PENDING") return <Authority kind="draft" />;
  return <Status tone={TONES[status] ?? "quiet"}>{codeLabel(status)}</Status>;
}

/** How many of each group the summary shows; the group's own view has all. */
const SUMMARY = { pendientes: 3, devueltas: 3, procesadas: 5 };
/** How many proposals of a full list bring their text with them. */
const SHEETS = 12;
/** Originals without pages to draw: their text is shown instead. */
const PLAIN_TEXT = /\.(?:md|markdown|txt|html?|json|csv|ya?ml)\b/iu;

/** A proposal: what it says first, then who and since when. */
function Sheet({ review }: { review: ReviewRow }) {
  const about = describeReview(review);
  const when = review.decision_at ?? review.updated_at ?? review.created_at;
  const sourceId = review.impact_manifest.sourceId;
  const text = <ProposalExcerpt reviewId={review.id} limit={7} />;
  return (
    <li>
      <Link href={`/reviews/${review.id}`}>
        <span className="sheet-view" aria-hidden="true">
          {typeof sourceId === "string" && !PLAIN_TEXT.test(about.title) ? (
            <PageImage sourceId={sourceId}>{text}</PageImage>
          ) : (
            text
          )}
        </span>
        <span className="sheet-text">
          <strong>{about.title}</strong>
          <span>
            {about.kind}
            {t(", de ")}
            {review.author_name ?? t("autor sin nombre")}
          </span>
          <WarningMarks validation={review.validation_report} />
          <span className="sheet-foot">
            <State status={review.status} />
            <time dateTime={when}>{timeAgo(when)}</time>
          </span>
        </span>
      </Link>
    </li>
  );
}

/** A proposal with what is needed to know if it is the one to decide now. */
function Detailed({
  review,
  preview,
  decides,
  several,
}: {
  review: ReviewRow;
  preview: boolean;
  decides: boolean;
  /** Whether it can be chosen with others: only what is read here. */
  several: boolean;
}) {
  const about = describeReview(review);
  const sourceId = review.impact_manifest.sourceId;
  return (
    <li>
      <div className="review-detail-text">
        <h3>
          <Link href={`/reviews/${review.id}`}>{about.title}</Link>
        </h3>
        <WarningMarks validation={review.validation_report} />
        {about.reason ? <p>{about.reason}</p> : null}
        <dl className="split-facts">
          <div>
            <dt>{t("Tipo")}</dt>
            <dd>{about.kind}</dd>
          </div>
          <div>
            <dt>{t("Base")}</dt>
            <dd>{review.vault_name ?? t("Sin nombre disponible")}</dd>
          </div>
          <div>
            <dt>{t("Propuesta de")}</dt>
            <dd>{review.author_name ?? t("Sin nombre disponible")}</dd>
          </div>
          <div>
            <dt>{t("Espera desde")}</dt>
            <dd>{timeAgo(review.created_at)}</dd>
          </div>
        </dl>
        {preview ? <ProposalExcerpt reviewId={review.id} limit={8} /> : null}
        <span className="actions">
          {several ? (
            <label className="review-pick">
              <input
                type="checkbox"
                name="review"
                value={review.id}
                form="approve-several"
              />
              {t("Elegir")}
            </label>
          ) : null}
          <Link className="button-primary" href={`/reviews/${review.id}`}>
            {decides ? t("Abrir y decidir") : t("Leer la propuesta")}
          </Link>
          {typeof sourceId === "string" ? (
            <Link className="button" href={`/sources/${sourceId}`}>
              {t("Leer el original")}
            </Link>
          ) : null}
        </span>
      </div>
      {preview &&
      typeof sourceId === "string" &&
      !PLAIN_TEXT.test(about.title) ? (
        <PageImage sourceId={sourceId} />
      ) : null}
    </li>
  );
}

function Decided({ reviews, full }: { reviews: ReviewRow[]; full: boolean }) {
  return (
    <table className="stack-table">
      <thead>
        <tr>
          <th>{t("Propuesta")}</th>
          <th>{t("Resultado")}</th>
          <th>{t("Motivo")}</th>
          {full ? (
            <>
              <th>{t("Base")}</th>
              <th>{t("Propuesta de")}</th>
            </>
          ) : null}
          <th className="is-number">{t("Decidida")}</th>
        </tr>
      </thead>
      <tbody>
        {reviews.map((review) => {
          const about = describeReview(review);
          const when =
            review.decision_at ?? review.updated_at ?? review.created_at;
          return (
            <tr key={review.id}>
              <td data-label={t("Propuesta")}>
                <Link className="cell-title" href={`/reviews/${review.id}`}>
                  {about.title}
                </Link>
                <span className="cell-support">{about.kind}</span>
                <WarningMarks validation={review.validation_report} />
              </td>
              <td data-label={t("Resultado")}>
                <State status={review.status} />
              </td>
              <td data-label={t("Motivo")} className="muted">
                {review.decision_reason ?? "—"}
              </td>
              {full ? (
                <>
                  <td data-label={t("Base")}>{review.vault_name ?? "—"}</td>
                  <td data-label={t("Propuesta de")}>
                    {review.author_name ?? "—"}
                  </td>
                </>
              ) : null}
              <td className="is-number" data-label={t("Decidida")}>
                <time dateTime={when}>
                  {full ? dateTimeLabel(when) : timeAgo(when)}
                </time>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export default async function ReviewsPage({
  searchParams,
}: {
  searchParams: Promise<{
    grupo?: string;
    bases?: string;
    aprobadas?: string;
    rechazos?: string;
  }>;
}) {
  const [{ grupo, bases, aprobadas, rechazos }, registry] = await Promise.all([
    searchParams,
    akpVaults<{ id: string; name: string }>(),
  ]);
  const decides = await can("knowledge:review");
  const everyBase = bases === "todas";
  const inUse = registry.chosen ? registry.vaults[0] : undefined;
  const { reviews } = await akp<{ reviews: ReviewRow[] }>(
    `/v1/reviews${inUse && !everyBase ? `?vaultId=${inUse.id}` : ""}`,
  );
  const only = REVIEW_GROUPS.find((group) => group.id === grupo)?.id;
  const groups = REVIEW_GROUPS.filter((group) => !only || group.id === only)
    .map(({ id, label }) => ({
      id,
      title: label,
      items: reviews.filter((review) => reviewGroup(review.status) === id),
    }))
    .filter((group) => group.items.length || only || group.id === "pendientes");
  // With nothing waiting, the last ones decided keep the page of use.
  const waiting = reviews.some(
    ({ status }) => reviewGroup(status) === "pendientes",
  );
  const latest =
    only || waiting
      ? []
      : reviews
          .filter((review) => review.decision_at)
          .sort((left, right) =>
            String(right.decision_at).localeCompare(String(left.decision_at)),
          )
          .slice(0, SUMMARY.pendientes);
  // What came of approving several, with the reason of each that was not.
  const refusals = (rechazos ?? "").split(",").flatMap((one) => {
    const [id, code = ""] = one.split(".");
    const review = reviews.find((each) => each.id === id);
    return review ? [{ review, code }] : [];
  });
  const count = (status: string) =>
    reviews.filter((review) => review.status === status).length;

  return (
    <main>
      <PageHeader
        title={t("Revisiones")}
        help={t(
          "Solo lo que apruebes aquí pasa a ser conocimiento que se cita.",
        )}
        state={
          <>
            <span>
              {count("APPROVED")}
              {t(" aprobadas")}
            </span>
            <span>
              {count("REJECTED")}
              {t(" rechazadas")}
            </span>
            {count("CHANGES_REQUESTED") ? (
              <span>
                {count("CHANGES_REQUESTED")}
                {t(" con cambios solicitados")}
              </span>
            ) : null}
          </>
        }
        actions={
          <>
            {only ? (
              <Link className="button" href="/reviews">
                {t("Ver el resumen")}
              </Link>
            ) : null}
            <IfMay permission="knowledge:propose">
              <Link className="button" href="/author">
                {t("Escribir un documento")}
              </Link>
            </IfMay>
          </>
        }
      />
      <OfBase
        name={inUse?.name}
        all={everyBase}
        href={only ? `/reviews?grupo=${only}` : "/reviews"}
      />
      {/^\d+$/u.test(aprobadas ?? "") ? (
        <Notice
          tone={refusals.length ? "attention" : "ok"}
          role="status"
          title={
            aprobadas === "1"
              ? t("1 propuesta aprobada")
              : t`${aprobadas} propuestas aprobadas`
          }
        >
          {refusals.length ? (
            <ul>
              {refusals.map(({ review, code }) => (
                <li key={review.id}>
                  <Link href={`/reviews/${review.id}`}>
                    {describeReview(review).title}
                  </Link>
                  : {APPROVAL_REFUSALS[code]?.why ?? code}
                </li>
              ))}
            </ul>
          ) : null}
        </Notice>
      ) : null}
      {groups.map((group) => {
        const shown = only
          ? group.items
          : group.items.slice(0, SUMMARY[group.id]);
        return (
          <section
            key={group.id}
            className="section"
            aria-labelledby={group.id}
          >
            <div className="section-head">
              <h2 id={group.id}>
                {group.id === "pendientes"
                  ? decides
                    ? t("Esperan tu decisión")
                    : t("Esperan revisión")
                  : group.title}{" "}
                <span className="count">{group.items.length}</span>
              </h2>
              {!only && group.items.length ? (
                <Link
                  href={`/reviews?grupo=${group.id}`}
                  aria-label={t`Ver todas con detalle: ${group.title}`}
                >
                  {t("Ver todas con detalle")}
                </Link>
              ) : null}
            </div>
            {!shown.length ? (
              <>
                <Empty>
                  {group.id === "pendientes"
                    ? t("No hay nada por decidir.")
                    : t("No hay propuestas en este grupo.")}
                </Empty>
                {latest.length ? (
                  <>
                    <h3 className="sheets-title">
                      {t("Lo último que se decidió")}
                    </h3>
                    <ul className="sheets">
                      {latest.map((review) => (
                        <Sheet key={review.id} review={review} />
                      ))}
                    </ul>
                  </>
                ) : null}
              </>
            ) : group.id !== "pendientes" ? (
              <Decided reviews={shown} full={Boolean(only)} />
            ) : only ? (
              <>
                <ul className="review-details">
                  {shown.map((review, index) => (
                    <Detailed
                      key={review.id}
                      review={review}
                      preview={index < SHEETS}
                      decides={decides}
                      several={decides && shown.length > 1 && index < SHEETS}
                    />
                  ))}
                </ul>
                {decides && shown.length > 1 ? (
                  <form
                    id="approve-several"
                    action={approveSeveral}
                    className="review-several"
                  >
                    <Field label={t("Motivo para las elegidas")}>
                      <input name="reason" required minLength={3} />
                    </Field>
                    <ConfirmSubmit
                      label={t("Aprobar las elegidas")}
                      question={t(
                        "¿Aprobar y publicar todas las que marcaste? Cada una queda con este motivo.",
                      )}
                      confirmLabel={t("Sí, aprobarlas")}
                    />
                  </form>
                ) : null}
              </>
            ) : (
              <ul className="sheets">
                {shown.map((review) => (
                  <Sheet key={review.id} review={review} />
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </main>
  );
}
