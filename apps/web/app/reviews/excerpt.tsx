import { t } from "../../lib/i18n";
import { akpOptional } from "../../lib/api";
import { proposalExcerpt } from "../../lib/proposal-excerpt";
import { joinBrokenLines } from "../../lib/proposal-text";
import { Inline } from "../components/inline";

/** The opening of a proposed document, read from the proposal itself. */
export async function ProposalExcerpt({
  reviewId,
  limit,
}: {
  reviewId: string;
  limit?: number;
}) {
  const review = await akpOptional<{ diff?: string }>(
    `/v1/reviews/${encodeURIComponent(reviewId)}`,
  );
  const excerpt = review ? proposalExcerpt(review.diff ?? "", limit) : null;
  if (!excerpt)
    return (
      <p className="muted">
        {t(
          "Cambia un documento que ya existe. Abre la propuesta para ver qué se añade y qué se quita.",
        )}
      </p>
    );
  return (
    <blockquote className="excerpt">
      {excerpt.blocks.map((block, index) =>
        block.kind === "heading" ? (
          <p key={index} className="excerpt-heading">
            <Inline text={block.text} />
          </p>
        ) : block.kind === "list" ? (
          <ul key={index}>
            {block.items.map((item, position) => (
              <li key={position}>
                <Inline text={item.text} />
              </li>
            ))}
          </ul>
        ) : "text" in block ? (
          <p key={index}>
            <Inline text={joinBrokenLines(block.text)} />
          </p>
        ) : null,
      )}
      {excerpt.more ? <p className="muted">{t("El texto continúa.")}</p> : null}
    </blockquote>
  );
}
