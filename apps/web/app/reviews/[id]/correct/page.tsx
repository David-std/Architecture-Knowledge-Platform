import { InBase } from "../../../components/base-menu";
import { PageHeader } from "../../../components/ui";
import { akpPage } from "../../../../lib/api";
import { t } from "../../../../lib/i18n";
import { decisionReason } from "../../../../lib/team-policies";
import { describeReview } from "../../../../lib/review-title";
import { CorrectForm, type CorrectedFile } from "../../../author/correct-form";

/** The proposal that came back, to correct it and send it again. */
export default async function CorrectReviewPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const id = encodeURIComponent((await params).id);
  const [review, { files }] = await Promise.all([
    akpPage<{
      vault_id?: string | null;
      decision_reason?: string | null;
      impact_manifest?: Record<string, unknown>;
    }>(`/v1/reviews/${id}`),
    akpPage<{ files: CorrectedFile[] }>(`/v1/reviews/${id}/files`),
  ]);
  return (
    <main>
      <InBase id={review.vault_id} />
      <PageHeader
        title={t("Corregir la propuesta")}
        description={describeReview(review).title}
      />
      <CorrectForm
        files={files}
        asked={decisionReason(review.decision_reason)}
        back={`/reviews/${id}`}
        returned={id}
      />
    </main>
  );
}
