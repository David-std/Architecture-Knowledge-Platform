import Link from "next/link";
import {
  Authority,
  Empty,
  PageHeader,
  Status,
  type Tone,
} from "../components/ui";
import { akp } from "../../lib/api";
import { codeLabel, dateTimeLabel, relativeTime } from "../../lib/labels";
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

function Entry({
  review,
  selected,
  query,
}: {
  review: ReviewRow;
  selected: boolean;
  query: string;
}) {
  const about = describeReview(review);
  const when = review.decision_at ?? review.updated_at ?? review.created_at;
  const content = (
    <>
      <strong>{about.title}</strong>
      <span className="pick-meta">
        <State status={review.status} />
        <time dateTime={when}>{relativeTime(when)}</time>
      </span>
    </>
  );
  // Wide screens preview beside the list; narrow ones open the proposal.
  return (
    <li>
      <Link
        className="pick pick-wide"
        href={`/reviews?${query}ver=${review.id}`}
        aria-current={selected ? "true" : undefined}
        scroll={false}
      >
        {content}
      </Link>
      <Link className="pick pick-narrow" href={`/reviews/${review.id}`}>
        {content}
      </Link>
    </li>
  );
}

export default async function ReviewsPage({
  searchParams,
}: {
  searchParams: Promise<{ ver?: string; grupo?: string }>;
}) {
  const [{ ver, grupo }, { reviews }] = await Promise.all([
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
  const listed = groups.flatMap((group) => group.items);
  const selected = listed.find((review) => review.id === ver) ?? listed[0];
  const about = selected ? describeReview(selected) : null;
  const open = selected?.status === "PENDING";

  return (
    <main>
      <PageHeader
        title="Revisiones"
        description="Solo lo que apruebes aquí pasa a ser conocimiento que se cita."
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
      <div className="split">
        <div className="split-list">
          {groups.map((group) => (
            <section key={group.id} aria-labelledby={group.id}>
              <h2 id={group.id}>
                {group.title} <span>{group.items.length}</span>
              </h2>
              {group.items.length ? (
                <ul>
                  {group.items.map((review) => (
                    <Entry
                      key={review.id}
                      review={review}
                      selected={review.id === selected?.id}
                      query={only ? `grupo=${only}&` : ""}
                    />
                  ))}
                </ul>
              ) : (
                <Empty>No hay propuestas en este grupo.</Empty>
              )}
            </section>
          ))}
        </div>
        {selected && about ? (
          <section className="split-view" aria-labelledby="preview-title">
            <div className="split-view-head">
              <div>
                <h2 id="preview-title">{about.title}</h2>
                {about.reason ? <p>{about.reason}</p> : null}
              </div>
              <Link
                className={open ? "button-primary" : "button"}
                href={`/reviews/${selected.id}`}
              >
                {open ? "Abrir y decidir" : "Abrir"}
              </Link>
            </div>
            <dl className="split-facts">
              <div>
                <dt>Estado</dt>
                <dd>
                  <State status={selected.status} />
                </dd>
              </div>
              <div>
                <dt>Tipo</dt>
                <dd>{about.kind}</dd>
              </div>
              <div>
                <dt>Base</dt>
                <dd>{selected.vault_name ?? "Sin nombre disponible"}</dd>
              </div>
              <div>
                <dt>Propuesta de</dt>
                <dd>{selected.author_name ?? "Sin nombre disponible"}</dd>
              </div>
              <div>
                <dt>{selected.decision_at ? "Decidida" : "Actualizada"}</dt>
                <dd>
                  {dateTimeLabel(
                    selected.decision_at ??
                      selected.updated_at ??
                      selected.created_at,
                  )}
                </dd>
              </div>
            </dl>
            {selected.decision_reason ? (
              <p>
                <strong>Motivo de la decisión:</strong>{" "}
                {selected.decision_reason}
              </p>
            ) : null}
            <h3>Texto propuesto</h3>
            <ProposalExcerpt reviewId={selected.id} limit={12} />
          </section>
        ) : null}
      </div>
    </main>
  );
}
