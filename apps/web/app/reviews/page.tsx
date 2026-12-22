import Link from "next/link";
import {
  Authority,
  Empty,
  PageHeader,
  Row,
  Rows,
  Section,
  Status,
  type Tone,
} from "../components/ui";
import { akp } from "../../lib/api";
import { codeLabel, dateTimeLabel } from "../../lib/labels";
import { describeReview } from "../../lib/review-title";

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

function ReviewItem({ review }: { review: ReviewRow }) {
  const about = describeReview(review);
  const open = review.status === "PENDING";
  const href = `/reviews/${review.id}`;
  return (
    <Row
      title={<Link href={href}>{about.title}</Link>}
      status={
        <>
          <Authority
            kind={review.status === "APPROVED" ? "approved" : "draft"}
          />
          {["PENDING", "APPROVED"].includes(review.status) ? null : (
            <Status tone={TONES[review.status] ?? "quiet"}>
              {codeLabel(review.status)}
            </Status>
          )}
        </>
      }
      summary={
        review.decision_reason
          ? `Motivo de la decisión: ${review.decision_reason}`
          : about.reason
      }
      meta={[
        about.kind,
        review.vault_name,
        review.author_name ? `Propuesta de ${review.author_name}` : null,
        review.decision_at
          ? `Decidida el ${dateTimeLabel(review.decision_at)}`
          : `Actualizada el ${dateTimeLabel(review.updated_at ?? review.created_at)}`,
      ]}
      action={
        <Link
          className={open ? "button-primary" : "button"}
          href={href}
          aria-label={`${open ? "Revisar" : "Ver"}: ${about.title}`}
        >
          {open ? "Revisar" : "Ver"}
        </Link>
      }
    />
  );
}

export default async function ReviewsPage() {
  const { reviews } = await akp<{ reviews: ReviewRow[] }>("/v1/reviews");
  const pending = reviews.filter((review) => review.status === "PENDING");
  const returned = reviews.filter(
    (review) => review.status === "CHANGES_REQUESTED",
  );
  const decided = reviews.filter(
    (review) => !["PENDING", "CHANGES_REQUESTED"].includes(review.status),
  );
  return (
    <main>
      <PageHeader
        title="Revisiones"
        description="Propuestas de cambio. Solo lo aprobado pasa a ser conocimiento que se cita."
        actions={
          <Link className="button" href="/author">
            Proponer conocimiento
          </Link>
        }
      />
      <Section id="reviews-pending" title={`Pendientes (${pending.length})`}>
        {pending.length ? (
          <Rows>
            {pending.map((review) => (
              <ReviewItem key={review.id} review={review} />
            ))}
          </Rows>
        ) : (
          <Empty>No hay propuestas esperando tu revisión.</Empty>
        )}
      </Section>
      {returned.length ? (
        <Section
          id="reviews-returned"
          title={`Con cambios solicitados (${returned.length})`}
          description="Esperan a que su autor las corrija."
        >
          <Rows>
            {returned.map((review) => (
              <ReviewItem key={review.id} review={review} />
            ))}
          </Rows>
        </Section>
      ) : null}
      {decided.length ? (
        <Section id="reviews-decided" title={`Procesadas (${decided.length})`}>
          <Rows>
            {decided.map((review) => (
              <ReviewItem key={review.id} review={review} />
            ))}
          </Rows>
        </Section>
      ) : null}
    </main>
  );
}
