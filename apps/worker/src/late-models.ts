/**
 * Proposals that were written before somebody chose the model of a task, or
 * while the one chosen could not be used. When the choice changes they get
 * that work, as if it had been there from the start: nobody has to add the
 * file again.
 */
import { CompilationPlan } from "@akp/compiler";
import {
  DocumentArtifact,
  ModelResidency,
  mostRestrictiveModelResidency,
} from "@akp/contracts";
import {
  decideReview,
  recordReviewDecisionOnIngestJob,
  type Postgres,
} from "@akp/postgres";
import {
  requestImageReading,
  type ImageReadingMetadata,
} from "./image-reading.js";
import {
  pagesDrawn,
  pagesToRead,
  requestPageReadings,
  type PageReadingMetadata,
} from "./page-reading.js";
import { proposeEntityRelations } from "./relation-extraction.js";
import {
  reviseWaitingDraft,
  type DraftOptions,
  type WaitingDraft,
} from "./waiting-draft.js";

interface LateReview extends WaitingDraft {
  space_id: string;
  source_id: string;
  title: string;
  media_type: string;
  residencies: string[];
  cost_policy: string | null;
  artifact: unknown;
  source_markdown: string | null;
  roles: string[];
}

const LACKS = `(m.role='IMAGE_READER' and (
     c.done#>>'{imageReading,status}' in ('NOT_CONFIGURED','WITHHELD','FAILED')
     or c.done#>>'{pageReading,status}' in ('NOT_CONFIGURED','WITHHELD')
     or c.done#>'{pageReading,pages}' @> '[{"outcome":"FAILED"}]')
   or m.role='RELATION_EXTRACTOR' and (
     not c.done ? 'relationExtraction'
     or c.done#>>'{relationExtraction,status}'
        in ('UNAVAILABLE','FAILED','WITHHELD')))`;

export async function takeUpLateModels(
  db: Postgres,
  options: DraftOptions,
): Promise<{ taken: number }> {
  const late = await db.pool.query<LateReview>(
    `select r.id,r.space_id,r.vault_id,r.branch_name,r.head_commit,
            r.base_commit,r.impact_manifest,s.id source_id,s.title,s.media_type,
            array[o.model_residency,p.model_residency,s.model_residency] residencies,
            s.model_cost_policy cost_policy,a.document_artifact artifact,
            a.source_markdown,array_agg(m.role) roles
       from reviews r
       cross join lateral (select r.impact_manifest->'compilation' done) c
       join space_model_roles m on m.space_id=r.space_id
       join ingest_jobs j on j.id::text=r.impact_manifest->>'jobId'
       join sources s on s.id::text=j.stage_outputs->>'sourceId'
       join spaces p on p.id=r.space_id
       join organizations o on o.id=p.organization_id
       join source_artifacts a
         on a.id::text=j.stage_outputs#>>'{extracted,source_artifact_id}'
      where r.status='PENDING' and jsonb_typeof(c.done)='object'
        and m.updated_at>coalesce(
              (c.done#>>array['choiceSeen',m.role])::timestamptz,r.created_at)
        and ${LACKS}
      group by r.id,s.id,o.id,p.id,a.id
      order by r.created_at limit $1`,
    [options.batchSize ?? 5],
  );
  for (const review of late.rows) await takeUp(db, options, review);
  return { taken: late.rows.length };
}

async function takeUp(
  db: Postgres,
  options: DraftOptions,
  review: LateReview,
): Promise<void> {
  const manifest = review.impact_manifest;
  const before = manifest.compilation as {
    imageReading?: ImageReadingMetadata;
    pageReading?: PageReadingMetadata;
    choiceSeen?: Record<string, string>;
  };
  const input = {
    spaceId: review.space_id,
    vaultId: review.vault_id,
    sourceId: review.source_id,
    title: review.title,
    mediaType: review.media_type,
    sourceText: review.source_markdown ?? "",
    residency: mostRestrictiveModelResidency(
      ...review.residencies.map((each) =>
        ModelResidency.catch("LOCAL_ONLY").parse(each),
      ),
    ),
    costPolicy:
      review.cost_policy === "NO_PAID"
        ? ("NO_PAID" as const)
        : ("PAID_ALLOWED" as const),
  };
  const now = new Date().toISOString();
  const compilation: Record<string, unknown> = {
    ...before,
    choiceSeen: {
      ...before.choiceSeen,
      ...Object.fromEntries(review.roles.map((role) => [role, now])),
    },
  };
  if (review.roles.includes("IMAGE_READER")) {
    const picture = before.imageReading
      ? await requestImageReading(db, input)
      : undefined;
    if (picture) compilation.imageReading = picture;
    const artifact = DocumentArtifact.safeParse(review.artifact);
    if (before.pageReading && artifact.success) {
      // What a model already said of a page stands.
      const settled = before.pageReading.pages.filter(
        ({ outcome }) => outcome && outcome !== "FAILED",
      );
      const seen = new Set(settled.map(({ page }) => page));
      const asked = await requestPageReadings(db, {
        ...input,
        pages: pagesToRead(
          artifact.data,
          await pagesDrawn(db, review.source_id),
        ).filter(({ page }) => !seen.has(page)),
      });
      if (asked)
        compilation.pageReading = {
          ...asked,
          pages: [...settled, ...asked.pages],
        };
    }
  }
  let revised: CompilationPlan | undefined;
  const plan = CompilationPlan.safeParse(manifest);
  if (review.roles.includes("RELATION_EXTRACTOR") && plan.success) {
    const proposed = await proposeEntityRelations(db, input, plan.data);
    if (proposed.metadata) compilation.relationExtraction = proposed.metadata;
    if (proposed.plan !== plan.data) revised = proposed.plan;
  }
  const settled = (more: object = {}) =>
    JSON.stringify({ ...manifest, ...more, compilation });
  if (
    revised &&
    (await reviseWaitingDraft(db, options, review, revised, settled))
  )
    return;
  await db.pool.query(
    `update reviews set impact_manifest=$2::jsonb,updated_at=now()
      where id=$1 and status='PENDING' and head_commit=$3`,
    [review.id, settled(), review.head_commit],
  );
}

/**
 * A document that was read again only for a model to look at it, and about
 * which the model had nothing to add: there is nothing to review.
 */
export async function closeProposalsWithNothingNew(
  db: Postgres,
): Promise<{ closed: number }> {
  const done = await db.pool.query<{
    id: string;
    space_id: string;
    vault_id: string;
    job_id: string;
  }>(
    `select r.id,r.space_id,r.vault_id,r.impact_manifest->>'jobId' job_id
       from reviews r
      where r.status='PENDING'
        and r.impact_manifest#>>'{compilation,sameAsDocument}'='true'
        and not r.impact_manifest ? 'draftRevision'
        and 'WAITING' not in (
          coalesce(r.impact_manifest#>>'{compilation,imageReading,status}',''),
          coalesce(r.impact_manifest#>>'{compilation,pageReading,status}',''),
          coalesce(r.impact_manifest#>>'{compilation,relationExtraction,status}',''))
      limit 25`,
  );
  let closed = 0;
  for (const review of done.rows) {
    const reason =
      "Read again: the model that looked at it had nothing to add.";
    if (
      await decideReview(db, {
        reviewId: review.id,
        status: "REJECTED",
        actorId: null,
        reason,
        spaceId: review.space_id,
      })
    ) {
      closed += 1;
      await recordReviewDecisionOnIngestJob(db, {
        jobId: review.job_id,
        state: "NO_MATERIAL",
        result: { disposition: "NO_MATERIAL", reason },
        spaceId: review.space_id,
        vaultId: review.vault_id,
      });
    }
  }
  return { closed };
}
