import { CompilationPlan } from "@akp/compiler";
import type { Postgres } from "@akp/postgres";
import {
  groundedGraph,
  relationSourceText,
  withRelations,
} from "./relation-extraction.js";
import { sourceDraft } from "./version-supersession.js";
import {
  reviseWaitingDraft,
  type DraftOptions,
  type WaitingDraft,
} from "./waiting-draft.js";

interface WaitingReview extends WaitingDraft {
  source_id: string | null;
  answer: unknown;
  material: string;
}

/**
 * Puts the relations an assistant found into the proposals that went on
 * without them. A proposal somebody already decided, or changed by hand, is
 * left as it is: its author's version wins.
 */
export async function completeWaitingRelations(
  db: Postgres,
  options: DraftOptions,
): Promise<{ completed: number; empty: number }> {
  const waiting = await db.pool.query<WaitingReview>(
    `select r.id,r.vault_id,r.branch_name,r.head_commit,r.base_commit,
            r.impact_manifest,j.stage_outputs->>'sourceId' source_id,
            t.answer,t.material
       from reviews r
       join model_tasks t
         on t.id::text=r.impact_manifest#>>'{compilation,relationExtraction,taskId}'
        and t.vault_id=r.vault_id and t.answer is not null
       left join ingest_jobs j on j.id::text=r.impact_manifest->>'jobId'
      where r.status='PENDING'
        and r.impact_manifest#>>'{compilation,relationExtraction,status}'='WAITING'
      order by r.created_at limit $1`,
    [options.batchSize ?? 5],
  );
  const summary = { completed: 0, empty: 0 };
  for (const review of waiting.rows) {
    const manifest = review.impact_manifest;
    const plan = CompilationPlan.safeParse(manifest);
    const draft = plan.success
      ? sourceDraft(plan.data, review.source_id ?? "")
      : undefined;
    let enriched: CompilationPlan | null = null;
    let relations = 0;
    if (plan.success && draft)
      try {
        const graph = groundedGraph(
          review.answer,
          relationSourceText(review.material),
        );
        relations = graph.relations.length;
        enriched = withRelations(plan.data, draft, graph);
      } catch {
        enriched = null;
      }
    const settled = (status: "PROPOSED" | "NONE", more: object = {}) =>
      JSON.stringify({
        ...manifest,
        ...more,
        compilation: {
          ...manifest.compilation,
          relationExtraction: {
            ...(manifest.compilation.relationExtraction as object),
            status,
            relationCount: status === "PROPOSED" ? relations : 0,
          },
        },
      });
    if (!enriched) {
      await db.pool.query(
        `update reviews set impact_manifest=$2::jsonb
          where id=$1 and status='PENDING' and head_commit=$3`,
        [review.id, settled("NONE"), review.head_commit],
      );
      summary.empty += 1;
      continue;
    }
    if (
      await reviseWaitingDraft(db, options, review, enriched, (more) =>
        settled("PROPOSED", more),
      )
    )
      summary.completed += 1;
  }
  return summary;
}
