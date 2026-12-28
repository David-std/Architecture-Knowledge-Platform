import { randomUUID } from "node:crypto";
import { managedPathsOfOtherVaults, type Postgres } from "@akp/postgres";
import { assertDocumentIdentities } from "./document-identity.js";
import {
  knowledgeStoreOf,
  managedRepositoryPath,
  withManagedRepositoryDraft,
} from "./managed-repository.js";

export interface ReviewDraftChange {
  path: string;
  content: string;
  reason?: string;
}

/** Two bases that share the repository root may not write the same path. */
export class ManagedPathOwnedError extends Error {
  readonly code = "PATH_OWNED_BY_ANOTHER_BASE";
  readonly statusCode = 409;
  constructor(readonly paths: readonly string[]) {
    super("PATH_OWNED_BY_ANOTHER_BASE");
    this.name = "ManagedPathOwnedError";
  }
}

export async function createReviewDraft(
  db: Postgres,
  input: {
    spaceId: string;
    vaultId: string;
    authorId: string | null;
    /** The principal that wrote the proposal: a person or their agent. */
    authorPrincipalId: string | null;
    summary: string;
    changes: readonly ReviewDraftChange[];
    impactManifest: Record<string, unknown>;
    validationReport: Record<string, unknown>;
    defaultReason: string;
  },
): Promise<{
  reviewId: string;
  branchName: string;
  baseRevision: string;
  headCommit: string;
  proposedChanges: Array<{
    path: string;
    operation: "CREATE" | "UPDATE";
    reasons: string[];
  }>;
}> {
  const taken = await managedPathsOfOtherVaults(db.pool, {
    vaultId: input.vaultId,
    paths: input.changes.map((change) => change.path),
  });
  if (taken.length) throw new ManagedPathOwnedError(taken);
  return withManagedRepositoryDraft(db, managedRepositoryPath(), async () => {
    const reviewId = randomUUID();
    const store = await knowledgeStoreOf(db, input.vaultId);
    const baseRevision = await store.ensureRepository(
      process.env.AKP_GIT_AUTHOR_NAME ?? "Architecture Knowledge Platform",
      process.env.AKP_GIT_AUTHOR_EMAIL ?? "akp@localhost",
    );
    await assertDocumentIdentities(db, store, input.vaultId, input.changes);
    const branchName = await store.createDraftBranch(reviewId, baseRevision);
    try {
      const proposedChanges = await Promise.all(
        input.changes.map(async (change) => ({
          path: change.path,
          operation: (await store.hasFileAtRevision(baseRevision, change.path))
            ? ("UPDATE" as const)
            : ("CREATE" as const),
          reasons: [change.reason ?? input.defaultReason],
        })),
      );
      for (const change of input.changes) {
        await store.writeDraftFile(change.path, change.content);
      }
      const headCommit = await store.commitAll(
        input.summary,
        process.env.AKP_GIT_AUTHOR_NAME ?? "Architecture Knowledge Platform",
        process.env.AKP_GIT_AUTHOR_EMAIL ?? "akp@localhost",
      );
      await db.pool.query(
        `
        insert into reviews(id,space_id,vault_id,branch_name,base_commit,head_commit,status,author_id,
                            author_principal_id,impact_manifest,validation_report)
        values($1,$2,$3,$4,$5,$6,'PENDING',$7,$8,$9::jsonb,$10::jsonb)
        `,
        [
          reviewId,
          input.spaceId,
          input.vaultId,
          branchName,
          baseRevision,
          headCommit,
          input.authorId,
          input.authorPrincipalId,
          JSON.stringify({ ...input.impactManifest, proposedChanges }),
          JSON.stringify(input.validationReport),
        ],
      );
      return {
        reviewId,
        branchName,
        baseRevision,
        headCommit,
        proposedChanges,
      };
    } catch (error) {
      await store.cleanupDraft(branchName).catch(() => undefined);
      throw error;
    }
  });
}
