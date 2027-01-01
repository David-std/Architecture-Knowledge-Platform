import type { Postgres, PostgresPoolClient } from "./index.js";
import type { PostgresQueryable } from "./transactions.js";

type ReviewRow = Record<string, unknown>;

/** Takes the repository publication lock when it is free or expired. */
export async function acquireRepositoryPublicationLock(
  db: Postgres,
  repositoryKey: string,
  owner: string,
): Promise<boolean> {
  const lock = await db.pool.query(
    `
    insert into repository_publication_locks(repository_key,owner,expires_at)
    values($1,$2,now()+interval '10 minutes')
    on conflict(repository_key) do update set
      owner=excluded.owner,expires_at=excluded.expires_at,updated_at=now()
    where repository_publication_locks.expires_at < now()
    returning owner
    `,
    [repositoryKey, owner],
  );
  return Boolean(lock.rowCount);
}

/** Extends a held publication lock; false when the lock was lost. */
export async function renewRepositoryPublicationLock(
  db: Postgres,
  repositoryKey: string,
  owner: string,
): Promise<boolean> {
  const renewed = await db.pool.query(
    `
    update repository_publication_locks
       set expires_at=now()+interval '10 minutes',updated_at=now()
     where repository_key=$1 and owner=$2 and expires_at > now()
     returning repository_key
    `,
    [repositoryKey, owner],
  );
  return Boolean(renewed.rowCount);
}

export async function releaseRepositoryPublicationLock(
  db: Postgres,
  repositoryKey: string,
  owner: string,
): Promise<void> {
  await db.pool.query(
    "delete from repository_publication_locks where repository_key=$1 and owner=$2",
    [repositoryKey, owner],
  );
}

/** Whether a durable ingest job in the review's scope produced the review. */
export async function ingestJobMatchesReviewScope(
  db: Postgres,
  input: {
    jobId: string;
    spaceId: string;
    vaultId: string;
    authorId: string | null;
  },
): Promise<boolean> {
  const source = await db.pool.query(
    `select 1
       from ingest_jobs
      where id::text=$1 and space_id=$2 and vault_id=$3
        and created_by is not distinct from $4::uuid
      limit 1`,
    [input.jobId, input.spaceId, input.vaultId, input.authorId],
  );
  return Boolean(source.rowCount);
}

/** Records a publication failure in the Error Book. */
export async function recordReviewEscape(
  db: Postgres,
  spaceId: string,
  rootCause: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  await db.pool.query(
    `
    insert into error_book(space_id,vault_id,error_type,status,root_cause,metadata)
    values($1,(select vault_id from reviews where id::text=$3::jsonb->>'reviewId'),
           'REVIEW_ESCAPE','OPEN',$2,$3::jsonb)
    `,
    [spaceId, rootCause, JSON.stringify(metadata)],
  );
}

/** Whether the ingest job's source and extracted artifact are still current;
 * locks the source row for share. */
export async function ingestReviewSourceIsCurrent(
  client: PostgresQueryable,
  jobId: string,
): Promise<boolean> {
  const result = await client.query(
    "select s.id from ingest_jobs j " +
      "join sources s on s.id=(j.stage_outputs->>'sourceId')::uuid " +
      "where j.id=$1 and s.status='ACTIVE' " +
      "and s.sha256=j.stage_outputs->'raw'->>'sha256' " +
      "and exists (select 1 from source_artifacts a " +
      "where a.id=(j.stage_outputs->'extracted'->>'source_artifact_id')::uuid " +
      "and a.source_id=s.id and a.source_hash=s.sha256) " +
      "for share of s",
    [jobId],
  );
  return Boolean(result.rowCount);
}

/** Moves a PUBLISHING review to APPROVED at the published revision. */
export async function approvePublishingReview(
  client: PostgresQueryable,
  reviewId: string,
  revision: string,
): Promise<boolean> {
  const approved = await client.query(
    `
    update reviews
       set status='APPROVED',decision_at=coalesce(decision_at,now()),
           merged_commit=$2,updated_at=now()
     where id=$1 and status='PUBLISHING'
     returning id
    `,
    [reviewId, revision],
  );
  return Boolean(approved.rowCount);
}

export async function completePublishedReviewIngestJob(
  client: PostgresQueryable,
  input: { jobId: string; revision: string; spaceId: string; vaultId: string },
): Promise<void> {
  await client.query(
    `
      update ingest_jobs set state='COMPLETED',updated_at=now(),
             result=coalesce(result,'{}'::jsonb)||$2::jsonb
       where id=$1 and space_id=$3 and vault_id=$4
      `,
    [
      input.jobId,
      JSON.stringify({ mergedCommit: input.revision }),
      input.spaceId,
      input.vaultId,
    ],
  );
}

export async function readReview(
  db: Postgres,
  reviewId: string,
): Promise<ReviewRow | undefined> {
  const result = await db.pool.query("select * from reviews where id=$1", [
    reviewId,
  ]);
  return result.rows[0] as ReviewRow | undefined;
}

export async function readReviewPublicationState(
  db: Postgres,
  reviewId: string,
): Promise<{ status?: unknown; merged_commit?: unknown } | undefined> {
  const latest = await db.pool.query(
    "select status,merged_commit from reviews where id=$1",
    [reviewId],
  );
  return latest.rows[0];
}

/** Publication reconciliation could not attribute the current main revision. */
export async function requirePublicationReconciliation(
  db: Postgres,
  reviewId: string,
): Promise<void> {
  await db.pool.query(
    `update reviews
            set status='PUBLICATION_RECOVERY_REQUIRED',
                decision_reason='Publication reconciliation requires manual review.',
                updated_at=now()
          where id=$1 and status='PUBLISHING'`,
    [reviewId],
  );
}

export async function requirePublicationRecovery(
  db: Postgres,
  reviewId: string,
  reason: string,
): Promise<void> {
  await db.pool.query(
    `update reviews
                    set status='PUBLICATION_RECOVERY_REQUIRED',
                        decision_reason=$2,updated_at=now()
                  where id=$1 and status='PUBLISHING'`,
    [reviewId, reason],
  );
}

/** A stale base or moved draft head sends a PUBLISHING review back to its
 * author. */
export async function returnConflictedPublicationToAuthor(
  db: Postgres,
  reviewId: string,
  reason: string,
): Promise<void> {
  await db.pool.query(
    `update reviews
                  set status='CHANGES_REQUESTED',merged_commit=null,
                      decision_by=null,decision_at=null,decision_reason=$2,
                      updated_at=now()
                where id=$1 and status='PUBLISHING'`,
    [reviewId, reason],
  );
}

export async function readReviewInSpaces(
  db: Postgres,
  reviewId: string,
  spaceIds: readonly string[],
): Promise<ReviewRow | undefined> {
  const found = await db.pool.query(
    "select * from reviews where id=$1 and space_id=any($2::uuid[])",
    [reviewId, spaceIds],
  );
  return found.rows[0] as ReviewRow | undefined;
}

/**
 * Proposals, the latest first, without the text of what they change: a list
 * of hundreds would carry whole documents. `contentStart` has its beginning,
 * where a document says its title; one proposal alone has it whole.
 */
export async function listReviews(
  db: Postgres,
  status: string,
  spaceIds: readonly string[],
  vaultId: string | null = null,
): Promise<ReviewRow[]> {
  const result = await db.pool.query(
    `
        select r.*, u.display_name author_name,
               v.name vault_name, v.vault_key,
               case when jsonb_typeof(r.impact_manifest->'proposedChanges')='array'
                    then jsonb_set(r.impact_manifest,'{proposedChanges}',
                           coalesce((select jsonb_agg((change-'content')
                                ||jsonb_strip_nulls(jsonb_build_object('contentStart',
                                     left(change->>'content',1500))))
                              from jsonb_array_elements(
                                r.impact_manifest->'proposedChanges') change),
                             '[]'::jsonb))
                    else r.impact_manifest end brief_manifest
         from reviews r
         left join users u on u.id=r.author_id
         left join vaults v on v.id=r.vault_id and v.space_id=r.space_id
         where ($1='' or r.status=$1) and r.space_id=any($2::uuid[])
           and ($3::uuid is null or r.vault_id=$3)
         order by r.created_at desc limit 5000
        `,
    [status, spaceIds, vaultId],
  );
  return (result.rows as Array<ReviewRow & { brief_manifest: unknown }>).map(
    ({ brief_manifest, ...row }) =>
      ({ ...row, impact_manifest: brief_manifest }) as ReviewRow,
  );
}

export async function readSubmittableReview(
  db: Postgres,
  reviewId: string,
  authorId: string | null,
  spaceIds: readonly string[],
): Promise<ReviewRow | undefined> {
  const review = await db.pool.query(
    `
        select * from reviews
         where id=$1 and author_id=$2 and space_id=any($3::uuid[])
           and status in ('PENDING','CHANGES_REQUESTED')
        `,
    [reviewId, authorId, spaceIds],
  );
  return review.rows[0] as ReviewRow | undefined;
}

export async function submitReview(
  db: Postgres,
  reviewId: string,
  authorId: string | null,
  spaceIds: readonly string[],
): Promise<ReviewRow | undefined> {
  const result = await db.pool.query(
    `
        update reviews set status='PENDING',updated_at=now()
         where id=$1 and author_id=$2 and space_id=any($3::uuid[])
           and status in ('PENDING','CHANGES_REQUESTED')
         returning id,status,space_id,vault_id
        `,
    [reviewId, authorId, spaceIds],
  );
  return result.rows[0] as ReviewRow | undefined;
}

export async function readRevisableReview(
  db: Postgres,
  reviewId: string,
  authorId: string | null,
  spaceIds: readonly string[],
): Promise<ReviewRow | undefined> {
  const found = await db.pool.query(
    `select * from reviews
          where id=$1 and author_id=$2 and space_id=any($3::uuid[])
            and status='CHANGES_REQUESTED'`,
    [reviewId, authorId, spaceIds],
  );
  return found.rows[0] as ReviewRow | undefined;
}

/** Points a CHANGES_REQUESTED review at its revised draft when the draft it
 * was revised from is still current. */
export async function reviseReviewDraft(
  db: Postgres,
  input: {
    reviewId: string;
    branchName: string;
    headCommit: string;
    impactManifest: string;
    validationReport: string;
    authorId: string | null;
    expectedHeadCommit: string;
    expectedBranchName: string;
    baseRevision: string;
  },
): Promise<ReviewRow | undefined> {
  const updated = await db.pool.query(
    `update reviews
              set branch_name=$2,head_commit=$3,
                  impact_manifest=$4::jsonb,validation_report=$5::jsonb,
                  decision_by=null,decision_at=null,decision_reason=null,
                  base_commit=$9,updated_at=now()
            where id=$1 and author_id=$6 and status='CHANGES_REQUESTED'
              and head_commit=$7 and branch_name=$8
            returning id,status,branch_name,head_commit`,
    [
      input.reviewId,
      input.branchName,
      input.headCommit,
      input.impactManifest,
      input.validationReport,
      input.authorId,
      input.expectedHeadCommit,
      input.expectedBranchName,
      input.baseRevision,
    ],
  );
  return updated.rows[0] as ReviewRow | undefined;
}

export async function listReviewComments(
  db: Postgres,
  reviewId: string,
): Promise<ReviewRow[]> {
  const comments = await db.pool.query(
    `select c.*,u.display_name author_name
       from review_comments c left join users u on u.id=c.author_id
      where c.review_id=$1 order by c.created_at`,
    [reviewId],
  );
  return comments.rows;
}

export async function readReviewEvidenceDetails(
  db: Postgres,
  spaceId: string,
  vaultId: string,
  evidenceIds: readonly string[],
): Promise<ReviewRow[]> {
  const result = await db.pool.query(
    `select e.id,e.source_id,s.title source_title,
                      e.locator,e.excerpt,e.created_at
                 from evidence e
                 join sources s on s.id=e.source_id
                where e.space_id=$1 and e.vault_id=$2
                  and e.id=any($3::uuid[])
                order by e.created_at,e.id
                limit 100`,
    [spaceId, vaultId, evidenceIds],
  );
  return result.rows;
}

export async function readReviewAssuranceFindings(
  db: Postgres,
  spaceId: string,
  vaultId: string,
  targetIds: readonly string[],
): Promise<ReviewRow[]> {
  const result = await db.pool.query(
    `select id,detector,detector_version,severity,category,scope_id,
                      target_ids,evidence_refs evidence_ids,support_set_ids,
                      code,summary,status,proposed_action,revision_set,
                      first_seen_at,last_seen_at
                 from assurance_findings
                where space_id=$1 and vault_id=$2
                  and status in ('OPEN','ACKNOWLEDGED')
                  and target_ids ?| $3::text[]
                order by
                  case severity
                    when 'CRITICAL' then 1
                    when 'HIGH' then 2
                    when 'MEDIUM' then 3
                    when 'LOW' then 4
                    else 5
                  end,
                  last_seen_at desc
                limit 100`,
    [spaceId, vaultId, targetIds],
  );
  return result.rows;
}

export async function readReviewGraphImpact(
  db: Postgres,
  spaceId: string,
  vaultId: string,
  documentIds: readonly string[],
): Promise<ReviewRow[]> {
  const result = await db.pool.query(
    `select r.id,r.from_document_id "from",r.to_document_id "to",
                      r.relation_type,r.weight,r.provenance,
                      source.external_id from_external_id,
                      source.path from_path,source.title from_title,
                      target.external_id to_external_id,
                      target.path to_path,target.title to_title
                 from knowledge_relations r
                 join knowledge_documents source on source.id=r.from_document_id
                 join knowledge_documents target on target.id=r.to_document_id
                where r.space_id=$1
                  and source.vault_id=$2 and target.vault_id=$2
                  and (
                    r.from_document_id=any($3::uuid[])
                    or r.to_document_id=any($3::uuid[])
                  )
                order by r.id
                limit 200`,
    [spaceId, vaultId, documentIds],
  );
  return result.rows;
}

export async function readReviewCodeImpact(
  db: Postgres,
  spaceId: string,
  vaultId: string,
  reviewId: string,
  documentIds: readonly string[],
): Promise<ReviewRow[]> {
  const result = await db.pool.query(
    `select id,project_id,document_id,review_id,relation_type,
                      knowledge_revision,code_repository,code_commit_sha,
                      code_node_identity,code_selector,created_at
                 from code_knowledge_links
                where space_id=$1 and vault_id=$2
                  and (
                    review_id=$3
                    or document_id=any($4::uuid[])
                  )
                order by created_at desc
                limit 100`,
    [spaceId, vaultId, reviewId, documentIds],
  );
  return result.rows;
}

export async function readReviewTemporalHead(
  db: Postgres,
  spaceId: string,
  vaultId: string,
): Promise<ReviewRow[]> {
  const result = await db.pool.query(
    `select revision_seq,revision_hash,updated_at
                 from truth_revision_heads
                where space_id=$1 and vault_id=$2
                limit 1`,
    [spaceId, vaultId],
  );
  return result.rows;
}

export async function readReviewTemporalFacts(
  db: Postgres,
  spaceId: string,
  vaultId: string,
  evidenceIds: readonly string[],
): Promise<ReviewRow[]> {
  const result = await db.pool.query(
    `select tf.id,tf.subject_ref,tf.predicate,tf.object,
                      tf.valid_from,tf.valid_to,tf.recorded_at,tf.lifecycle,
                      tf.truth_revision_hash,tf.truth_revision_seq,
                      tf.support_set_id
                 from temporal_facts tf
                 join truth_support_sets support on support.id=tf.support_set_id
                where tf.space_id=$1 and tf.vault_id=$2
                  and support.evidence_ids && $3::uuid[]
                order by tf.truth_revision_seq desc,tf.recorded_at desc
                limit 100`,
    [spaceId, vaultId, evidenceIds],
  );
  return result.rows;
}

export async function readReviewAffectedEvals(
  db: Postgres,
  spaceId: string,
  vaultId: string,
  reviewId: string,
): Promise<ReviewRow[]> {
  const result = await db.pool.query(
    `select outbox.event_id,outbox.created_at requested_at,
                      run.id run_id,run.eval_pack,run.corpus_revision,
                      run.status,run.metrics,run.created_at run_created_at
                 from event_outbox outbox
                 left join eval_runs run on run.trigger_event_id=outbox.event_id
                where outbox.space_id=$1 and outbox.vault_id=$2
                  and outbox.resource_id=$3
                  and outbox.event_type='ImpactedEvalRunRequested'
                order by outbox.created_at desc
                limit 50`,
    [spaceId, vaultId, reviewId],
  );
  return result.rows;
}

export async function readReviewAffectedTests(
  db: Postgres,
  spaceId: string,
  vaultId: string,
  reviewId: string,
  documentIds: readonly string[],
): Promise<ReviewRow[]> {
  const result = await db.pool.query(
    `select distinct
                      link.id code_link_id,link.document_id,
                      link.code_repository,link.code_commit_sha,
                      test.id test_node_id,test.kind test_kind,
                      test.canonical_key,test.payload test_payload,
                      edge.derivation,edge.confidence,
                      edge.provenance_revision,edge.source_ids,
                      edge.evidence_ids,edge.locator_refs
                 from code_knowledge_links link
                 join federated_graph_nodes target
                   on target.space_id=link.space_id
                  and target.graph_domain='CODE'
                  and target.scope_id=link.code_node_identity->>'scopeId'
                  and target.kind=link.code_node_identity->>'kind'
                  and target.canonical_key=
                      link.code_node_identity->>'canonicalKey'
                  and target.revision=link.code_node_identity->>'revision'
                 join federated_graph_edges edge
                   on edge.space_id=link.space_id
                  and edge.to_node_id=target.id
                  and edge.relation_type='TESTS'
                 join federated_graph_nodes test on test.id=edge.from_node_id
                where link.space_id=$1 and link.vault_id=$2
                  and (
                    link.review_id=$3
                    or link.document_id=any($4::uuid[])
                  )
                order by test.canonical_key
                limit 100`,
    [spaceId, vaultId, reviewId, documentIds],
  );
  return result.rows;
}

/**
 * Persists the compensated state of a failed publication in one transaction.
 * Resolves to the error that rolled it back, or null when it committed.
 */
export async function persistPublicationCompensation(
  db: Postgres,
  input: {
    reviewId: string;
    canonicalRevision: string;
    reason: string;
    vaultId: string;
    spaceId: string;
  },
): Promise<unknown> {
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const compensated = await client.query(
      `
                update reviews
                   set status='CHANGES_REQUESTED',merged_commit=null,
                       base_commit=$2,
                       decision_by=null,decision_at=null,
                       decision_reason=$3,updated_at=now()
                 where id=$1 and status='PUBLISHING'
                 returning id
                `,
      [input.reviewId, input.canonicalRevision, input.reason],
    );
    if (!compensated.rowCount) {
      throw new Error("PUBLICATION_COMPENSATION_STATE_LOST");
    }
    if (
      !(await advanceVaultCurrentRevision(
        client,
        input.vaultId,
        input.spaceId,
        input.canonicalRevision,
      ))
    ) {
      throw new Error("PUBLICATION_COMPENSATION_VAULT_UNAVAILABLE");
    }
    await client.query("commit");
    return null;
  } catch (error) {
    await client.query("rollback");
    return error;
  } finally {
    client.release();
  }
}

/** Moves an enabled vault's current revision; false when it is unavailable. */
export async function advanceVaultCurrentRevision(
  client: PostgresQueryable,
  vaultId: string,
  spaceId: string,
  revision: string,
): Promise<boolean> {
  const advanced = await client.query(
    `update vaults
                set current_revision=$3
              where id=$1 and space_id=$2 and enabled
              returning id`,
    [vaultId, spaceId, revision],
  );
  return Boolean(advanced.rowCount);
}

/** Applies a reject or changes-requested decision; false when the review was
 * already decided. A rejection also rejects its pending decision candidates. */
export async function decideReview(
  db: Postgres,
  input: {
    reviewId: string;
    status: string;
    actorId: string | null;
    reason: string | null;
    spaceId: string;
  },
): Promise<boolean> {
  const transitioned = await db.pool.query(
    `
        with transitioned as (
          update reviews
             set status=$2,decision_by=$3,decision_at=now(),
                 decision_reason=$4,
                 review_round=case when $2='CHANGES_REQUESTED' then review_round+1 else review_round end,
                 updated_at=now()
           where id=$1 and space_id=$5 and status in ('PENDING','CHANGES_REQUESTED')
           returning id,status
        ),
        rejected_decision as (
          update workspace_decision_candidates
             set status='REJECTED',version=version+1,updated_at=now()
           where review_id in (select id from transitioned)
             and $2='REJECTED'
             and status='PENDING_REVIEW'
           returning id
        )
        select id,status from transitioned
        `,
    [input.reviewId, input.status, input.actorId, input.reason, input.spaceId],
  );
  return Boolean(transitioned.rowCount);
}

export async function recordReviewDecisionOnIngestJob(
  db: Postgres,
  input: {
    jobId: string;
    state: string;
    result: Record<string, unknown>;
    spaceId: string;
    vaultId: string;
  },
): Promise<void> {
  await db.pool.query(
    `
          update ingest_jobs
             set state=$2,updated_at=now(),
                 result=coalesce(result,'{}'::jsonb)||$3::jsonb
           where id=$1 and space_id=$4 and vault_id=$5
          `,
    [
      input.jobId,
      input.state,
      JSON.stringify(input.result),
      input.spaceId,
      input.vaultId,
    ],
  );
}

export async function readRollbackableReview(
  db: Postgres,
  reviewId: string,
  spaceIds: readonly string[],
): Promise<ReviewRow | undefined> {
  const found = await db.pool.query(
    `
        select * from reviews
         where id=$1 and space_id=any($2::uuid[]) and status='APPROVED'
        `,
    [reviewId, spaceIds],
  );
  return found.rows[0] as ReviewRow | undefined;
}

export async function claimReviewRollback(
  db: Postgres,
  reviewId: string,
  spaceId: string,
): Promise<boolean> {
  const claimed = await db.pool.query(
    `
          update reviews set status='ROLLING_BACK',updated_at=now()
           where id=$1 and space_id=$2 and status='APPROVED'
           returning id
          `,
    [reviewId, spaceId],
  );
  return Boolean(claimed.rowCount);
}

export async function completeReviewRollback(
  client: PostgresPoolClient,
  reviewId: string,
  reason: string,
): Promise<boolean> {
  const completed = await client.query(
    `
            update reviews set status='ROLLED_BACK',decision_reason=$2,updated_at=now()
             where id=$1 and status='ROLLING_BACK'
             returning id
            `,
    [reviewId, reason],
  );
  return Boolean(completed.rowCount);
}

/**
 * Restores an APPROVED review and its vault revision after a failed rollback
 * in one transaction. Resolves to the error that rolled it back, or null when
 * it committed.
 */
export async function persistRollbackRecovery(
  db: Postgres,
  input: {
    reviewId: string;
    reason: string;
    vaultId: string;
    spaceId: string;
    canonicalRevision: string;
  },
): Promise<unknown> {
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const restored = await client.query(
      `
                update reviews
                   set status='APPROVED',decision_reason=$2,updated_at=now()
                 where id=$1 and status='ROLLING_BACK'
                 returning id
                `,
      [input.reviewId, input.reason],
    );
    if (!restored.rowCount) {
      throw new Error("ROLLBACK_RECOVERY_STATE_LOST");
    }
    if (
      !(await advanceVaultCurrentRevision(
        client,
        input.vaultId,
        input.spaceId,
        input.canonicalRevision,
      ))
    ) {
      throw new Error("ROLLBACK_RECOVERY_VAULT_UNAVAILABLE");
    }
    await client.query("commit");
    return null;
  } catch (error) {
    await client.query("rollback");
    return error;
  } finally {
    client.release();
  }
}

export async function requireRollbackRecovery(
  db: Postgres,
  reviewId: string,
  reason: string,
): Promise<void> {
  await db.pool.query(
    `
            update reviews
               set status='ROLLBACK_RECOVERY_REQUIRED',
                   decision_reason=$2,updated_at=now()
             where id=$1 and status='ROLLING_BACK'
            `,
    [reviewId, reason],
  );
}

export async function insertReviewComment(
  db: Postgres,
  input: {
    reviewId: string;
    authorId: string | null;
    path: string | null;
    line: number | null;
    body: string;
    spaceIds: readonly string[];
  },
): Promise<ReviewRow | undefined> {
  const result = await db.pool.query(
    `
        insert into review_comments(review_id,author_id,path,line,body)
        select $1,$2,$3,$4,$5 from reviews r
         where r.id=$1 and r.space_id=any($6::uuid[])
        returning *
        `,
    [
      input.reviewId,
      input.authorId,
      input.path,
      input.line,
      input.body,
      input.spaceIds,
    ],
  );
  return result.rows[0] as ReviewRow | undefined;
}

/** Publishing takes a moment: longer than this, and something else is wrong. */
const TURN_WAITED_MS = 15_000;

/**
 * The same, waiting for its turn. Two proposals approved at the same moment
 * are published one after the other, and nobody has to approve one again.
 */
export async function waitForRepositoryPublicationLock(
  db: Postgres,
  repositoryKey: string,
  owner: string,
): Promise<boolean> {
  const until = Date.now() + TURN_WAITED_MS;
  for (;;) {
    if (await acquireRepositoryPublicationLock(db, repositoryKey, owner))
      return true;
    if (Date.now() >= until) return false;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/** Whether an assistant of this person, and not the person, proposed it. */
export async function wasProposedByAgentOf(
  db: Postgres,
  input: {
    userId: string;
    authorId: string | null;
    authorPrincipalId: string | null;
  },
): Promise<boolean> {
  if (input.authorId !== input.userId || !input.authorPrincipalId) return false;
  const { rowCount } = await db.pool.query(
    "select 1 from principals where id=$1 and kind='AGENT_PROCESS'",
    [input.authorPrincipalId],
  );
  return Boolean(rowCount);
}
