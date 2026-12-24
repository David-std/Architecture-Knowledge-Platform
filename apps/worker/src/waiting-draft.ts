import type { CompilationPlan } from "@akp/compiler";
import { GitKnowledgeStore } from "@akp/git-store";
import {
  readVaultManagedRoot,
  withManagedRepositoryDraftLock,
  type Postgres,
} from "@akp/postgres";

export interface DraftOptions {
  repositoryPath: string;
  repositoryKey: string;
  authorName: string;
  authorEmail: string;
  batchSize?: number;
}

/** A pending proposal that went on while somebody had part of its work. */
export interface WaitingDraft {
  id: string;
  vault_id: string;
  branch_name: string;
  head_commit: string;
  base_commit: string;
  impact_manifest: Record<string, unknown> & {
    draftRevision?: number;
    compilation: Record<string, unknown>;
  };
}

/**
 * Puts a completed draft in the place of the one a pending proposal has.
 * False when somebody decided or changed the proposal meanwhile: what they
 * saw is what counts.
 */
export async function reviseWaitingDraft(
  db: Postgres,
  options: DraftOptions,
  review: WaitingDraft,
  plan: CompilationPlan,
  manifestWith: (more: object) => string,
): Promise<boolean> {
  const revision = (review.impact_manifest.draftRevision ?? 1) + 1;
  return withManagedRepositoryDraftLock(db, options.repositoryKey, async () => {
    const store = new GitKnowledgeStore(options.repositoryPath, {
      root: await readVaultManagedRoot(db, review.vault_id),
    });
    const branch = await store.createDraftBranch(
      `${review.id}-r${revision}`,
      review.base_commit,
    );
    try {
      for (const change of plan.proposedChanges)
        await store.writeDraftFile(change.path, change.content);
      const head = await store.commitAll(
        `knowledge: complete the draft of ${review.id}`,
        options.authorName,
        options.authorEmail,
      );
      const updated = await db.pool.query(
        `update reviews
              set branch_name=$2,head_commit=$3,impact_manifest=$4::jsonb,
                  updated_at=now()
            where id=$1 and status='PENDING' and head_commit=$5
            returning id`,
        [
          review.id,
          branch,
          head,
          manifestWith({
            proposedChanges: plan.proposedChanges,
            draftRevision: revision,
          }),
          review.head_commit,
        ],
      );
      await store
        .cleanupDraft(updated.rowCount ? review.branch_name : branch)
        .catch(() => undefined);
      return Boolean(updated.rowCount);
    } catch (error) {
      await store.cleanupDraft(branch).catch(() => undefined);
      throw error;
    }
  });
}
