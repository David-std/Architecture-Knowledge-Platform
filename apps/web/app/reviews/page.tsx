import { PageImage } from "../components/page-image";
import Link from "next/link";
import {
  Authority,
  Empty,
  PageHeader,
  Status,
  type Tone,
} from "../components/ui";
import { akp } from "../../lib/api";
import { codeLabel, timeAgo } from "../../lib/labels";
import { REVIEW_GROUPS, reviewGroup } from "../../lib/review-groups";
import { describeReview } from "../../lib/review-title";
import { ProposalExcerpt } from "./excerpt";

type ReviewRow = {
  id: string;
  status: string;
  author_name?: string | null;
  vault_name?: string | null;
  impact_manifest: Record<string, unknown>;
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

/** How many proposals show their text; the rest are listed by name. */
const SHEETS = 6;
const DECIDED = 12;
/** Originals without pages to draw: their text is shown instead. */
const PLAIN_TEXT = /\.(?:md|markdown|txt|html?|json|csv|ya?ml)\b/iu;

/** A proposal that waits: what it says first, then who and since when. */
function Sheet({ review, preview }: { review: ReviewRow; preview: boolean }) {
  const about = describeReview(review);
  const when = review.updated_at ?? review.created_at;
  const sourceId = review.impact_manifest.sourceId;
  const text = <ProposalExcerpt reviewId={review.id} limit={7} />;
  return (
    <li>
      <Link href={`/reviews/${review.id}`}>
        {preview ? (
          <span className="sheet-view" aria-hidden="true">
            {typeof sourceId === "string" && !PLAIN_TEXT.test(about.title) ? (
              <PageImage sourceId={sourceId}>{text}</PageImage>
            ) : (
              text
            )}
          </span>
        ) : null}
        <span className="sheet-text">
          <strong>{about.title}</strong>
          <span>
            {about.kind}, de {review.author_name ?? "autor sin nombre"}
          </span>
          <span className="sheet-foot">
            <Authority kind="draft" />
            <time dateTime={when}>{timeAgo(when)}</time>
          </span>
        </span>
      </Link>
    </li>
  );
}

function Decided({ reviews, all }: { reviews: ReviewRow[]; all: boolean }) {
  const shown = all ? reviews : reviews.slice(0, DECIDED);
  return (
    <>
      <table className="stack-table">
        <thead>
          <tr>
            <th>Propuesta</th>
            <th>Resultado</th>
            <th>Motivo</th>
            <th className="is-number">Decidida</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((review) => {
            const about = describeReview(review);
            const when =
              review.decision_at ?? review.updated_at ?? review.created_at;
            return (
              <tr key={review.id}>
                <td data-label="Propuesta">
                  <Link className="cell-title" href={`/reviews/${review.id}`}>
                    {about.title}
                  </Link>
                  <span className="cell-support">{about.kind}</span>
                </td>
                <td data-label="Resultado">
                  <State status={review.status} />
                </td>
                <td data-label="Motivo" className="muted">
                  {review.decision_reason ?? "—"}
                </td>
                <td className="is-number" data-label="Decidida">
                  <time dateTime={when}>{timeAgo(when)}</time>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {shown.length < reviews.length ? (
        <p>
          <Link href="/reviews?grupo=procesadas">
            Ver las {reviews.length} decididas
          </Link>
        </p>
      ) : null}
    </>
  );
}

export default async function ReviewsPage({
  searchParams,
}: {
  searchParams: Promise<{ grupo?: string }>;
}) {
  const [{ grupo }, { reviews }] = await Promise.all([
    searchParams,
    akp<{ reviews: ReviewRow[] }>("/v1/reviews"),
  ]);
  const only = REVIEW_GROUPS.find((group) => group.id === grupo)?.id;
  const groups = REVIEW_GROUPS.filter((group) => !only || group.id === only)
    .map(({ id, label }) => ({
      id,
      title: label,
      items: reviews.filter((review) => reviewGroup(review.status) === id),
    }))
    .filter((group) => group.items.length || only || group.id === "pendientes");
  const count = (status: string) =>
    reviews.filter((review) => review.status === status).length;

  return (
    <main>
      <PageHeader
        title="Revisiones"
        help="Solo lo que apruebes aquí pasa a ser conocimiento que se cita."
        state={
          <>
            <span>{count("APPROVED")} aprobadas</span>
            <span>{count("REJECTED")} rechazadas</span>
            {count("CHANGES_REQUESTED") ? (
              <span>{count("CHANGES_REQUESTED")} con cambios pedidos</span>
            ) : null}
          </>
        }
        actions={
          <>
            {only ? (
              <Link className="button" href="/reviews">
                Ver todas
              </Link>
            ) : null}
            <Link className="button" href="/author">
              Proponer conocimiento
            </Link>
          </>
        }
      />
      {groups.map((group) => (
        <section
          key={group.id}
          className="review-group"
          aria-labelledby={group.id}
        >
          <h2 id={group.id}>
            {group.id === "pendientes" ? "Esperan tu decisión" : group.title}{" "}
            <span className="count">{group.items.length}</span>
          </h2>
          {!group.items.length ? (
            <Empty>
              {group.id === "pendientes"
                ? "No hay nada por decidir."
                : "No hay propuestas en este grupo."}
            </Empty>
          ) : group.id === "pendientes" ? (
            <ul className="sheets">
              {group.items.map((review, index) => (
                <Sheet
                  key={review.id}
                  review={review}
                  preview={index < SHEETS}
                />
              ))}
            </ul>
          ) : (
            <Decided reviews={group.items} all={Boolean(only)} />
          )}
        </section>
      ))}
    </main>
  );
}
