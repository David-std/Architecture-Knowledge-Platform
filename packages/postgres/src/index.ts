import { metrics } from "@opentelemetry/api";
import pg from "pg";
import { assertTestDatabaseSafety } from "./database-safety.js";

export type PostgresPoolClient = pg.PoolClient;

export * from "./vault-registry.js";
export * from "./authorization-port.js";
export * from "./outbox.js";
export * from "./knowledge-profile-registry.js";
export * from "./knowledge-profile-governance.js";
export * from "./workspace-coordination.js";
export * from "./workspace-presence.js";
export * from "./context-revision-set.js";
export * from "./principals.js";
export * from "./vault-member-access.js";
export {
  managedPathsOfOtherVaults,
  readVaultManagedRoot,
} from "./vault-managed-root.js";
export * from "./agent-connections.js";
export * from "./asked-questions.js";
export * from "./project-history.js";
export * from "./replacements.js";
export * from "./graph-records.js";
export * from "./organizations.js";
export * from "./own-account.js";
export * from "./team-context-fabric.js";
export * from "./decision-workflow.js";
export * from "./federated-graph.js";
export * from "./epistemic-graph.js";
export * from "./temporal-truth.js";
export * from "./context-fabric-node.js";
export * from "./assurance.js";
export * from "./source-connectors.js";
export * from "./ticket-write-back.js";
export * from "./team-governance-policies.js";
export * from "./operational-reconciliation.js";
export * from "./database-safety.js";
export * from "./model-roles.js";
export * from "./source-screening.js";
export * from "./source-classification.js";
export type { KnowledgeRetrievalScope } from "./knowledge-retrieval-scope.js";
export * from "./knowledge-retrieval-records.js";
export * from "./knowledge-retrieval-lexical.js";
export * from "./knowledge-retrieval-vector.js";
export * from "./knowledge-retrieval-document-channels.js";
export * from "./knowledge-retrieval-graph.js";
export * from "./knowledge-retrieval-entity-graph.js";
export * from "./entity-themes.js";
export * from "./knowledge-entity-navigation.js";
export * from "./knowledge-retrieval-readiness.js";
export * from "./knowledge-retrieval-as-of.js";
export * from "./knowledge-retrieval-visual.js";
export * from "./search-vocabulary.js";
export * from "./context-packets.js";
export * from "./extraction-provider-activation.js";
export * from "./tool-connections.js";
export * from "./transactions.js";
export * from "./audit-events.js";
export * from "./source-objects.js";
export * from "./code-maps.js";
export * from "./projects.js";
export * from "./provider-credentials.js";
export * from "./vault-covers.js";
export * from "./web-sessions.js";
export * from "./web-sign-in.js";
export * from "./password-credentials.js";
export * from "./knowledge-documents.js";
export * from "./vault-retrieval-settings.js";
export * from "./knowledge-export.js";
export * from "./error-book.js";
export * from "./evaluation-runs.js";
export * from "./code-knowledge-links.js";
export * from "./schema-dry-runs.js";
export * from "./ingest-jobs.js";
export * from "./audit-export-records.js";
export * from "./knowledge-governance.js";
export * from "./knowledge-records.js";
export * from "./model-tasks.js";
export * from "./model-role-state.js";
export * from "./vault-services.js";
export * from "./password-links.js";
export * from "./operator-records.js";
export * from "./schema-migrations.js";
export * from "./review-records.js";
export * from "./managed-repository-locks.js";

export interface PostgresOptions {
  onIdleClientError?: (error: Error) => void;
}

export class Postgres {
  readonly pool: pg.Pool;

  constructor(databaseUrl: string, options: PostgresOptions = {}) {
    assertTestDatabaseSafety(databaseUrl);
    this.pool = new pg.Pool({
      connectionString: databaseUrl,
      // The planner takes the scope of a person for more rows than it has, and
      // then compiles queries that run for less time than their compilation.
      onConnect: async (client) => {
        await client.query("set jit=off");
      },
    });
    this.pool.on("error", (error) => {
      options.onIdleClientError?.(error);
    });
  }

  async health(): Promise<boolean> {
    const result = await this.pool.query("select 1 as ok");
    return result.rows[0]?.ok === 1;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

function recordIngestJobAge(job: Record<string, unknown>): void {
  const rawCreatedAt = job.created_at;
  const createdAt =
    rawCreatedAt instanceof Date
      ? rawCreatedAt
      : typeof rawCreatedAt === "string" || typeof rawCreatedAt === "number"
        ? new Date(rawCreatedAt)
        : null;
  const createdAtMs = createdAt?.getTime();
  if (createdAtMs === undefined || !Number.isFinite(createdAtMs)) return;
  const state = typeof job.state === "string" ? job.state : "UNKNOWN";
  metrics
    .getMeter("architecture-knowledge-platform", "0.3.0")
    .createHistogram("ingest_job_age", {
      description: "Age of an ingest job when a worker successfully claims it.",
      unit: "s",
    })
    .record(Math.max(0, (Date.now() - createdAtMs) / 1000), { state });
}

/**
 * Takes the next job. One whose lease ran out with an owner was left by a
 * worker that stopped in the middle of it, and that counts as an attempt:
 * a file that brings the worker down would otherwise do it for ever.
 */
export async function claimNextIngestJob(
  db: Postgres,
  workerId: string,
  leaseSeconds = 60,
): Promise<Record<string, unknown> | null> {
  const result = await db.pool.query(
    `
    with candidate as (
      select id
      from ingest_jobs
      where state in (
        'RECEIVED', 'HASHED', 'STORED', 'NORMALIZING', 'ANALYZING',
        'PLANNED', 'DRAFTED', 'VALIDATING'
      )
        and cancelled_at is null
        and next_attempt_at <= now()
        and (lease_expires_at is null or lease_expires_at < now())
      order by created_at
      for update skip locked
      limit 1
    )
    update ingest_jobs j
    set lease_owner = $1,
        lease_expires_at = now() + make_interval(secs => $2),
        attempts = attempts + case when lease_owner is null then 0 else 1 end,
        version = version + 1,
        heartbeat_at = now(),
        updated_at = now()
    from candidate
    where j.id = candidate.id
    returning j.*
    `,
    [workerId, leaseSeconds],
  );
  const job = (result.rows[0] as Record<string, unknown> | undefined) ?? null;
  if (job) recordIngestJobAge(job);
  return job;
}

export type KnowledgeLintTrigger =
  | "MANUAL"
  | "MERGE"
  | "SOURCE_UPDATE"
  | "SCHEMA_UPDATE"
  | "INDEX_REBUILD"
  | "SCHEDULED";

export interface KnowledgeLintResult {
  id: string;
  spaceId: string;
  vaultId: string;
  trigger: KnowledgeLintTrigger;
  status: "PASSED" | "FINDINGS";
  corpusRevision: string;
  findings: Array<{ code: string; resource_id: string; detail: string }>;
}

export async function runKnowledgeLint(
  db: Postgres,
  spaceId: string,
  vaultId: string,
  trigger: KnowledgeLintTrigger,
): Promise<KnowledgeLintResult> {
  if (!vaultId.trim()) throw new Error("VAULT_SCOPE_REQUIRED");
  const findings = await db.pool.query<{
    code: string;
    resource_id: string;
    detail: string;
  }>(
    `
    select 'STALE_KNOWLEDGE'::text code,id::text resource_id,refresh_status::text detail
      from knowledge_documents
     where space_id=$1 and vault_id=$2
       and lifecycle in ('ACTIVE','DISPUTED')
       and refresh_status<>'CURRENT'
    union all
    select 'OPEN_CONTRADICTION',id::text,status::text
      from contradiction_clusters
     where space_id=$1 and vault_id=$2 and status<>'RESOLVED'
    union all
    select 'DUPLICATE_EXTERNAL_ID',external_id,count(*)::text
      from knowledge_documents
     where space_id=$1 and vault_id=$2 and external_id is not null
     group by vault_id,external_id having count(*)>1
    union all
    select 'UNUSED_SOURCE',s.id::text,s.status::text
      from sources s
     where s.space_id=$1 and s.vault_id=$2 and s.status='ACTIVE'
       and not exists(
         select 1 from evidence e where e.source_id=s.id and e.vault_id=$2
       )
    union all
    select 'ORPHAN_ACTIVE_KNOWLEDGE',d.id::text,d.path::text
      from knowledge_documents d
     where d.space_id=$1 and d.vault_id=$2 and d.lifecycle='ACTIVE'
       and d.layer not in ('source','resource','root')
       and coalesce(d.external_id,'') not like 'RAW-%'
       and not exists(
         select 1 from knowledge_relations r
          where r.space_id=$1
            and (r.from_document_id=d.id or r.to_document_id=d.id)
            and exists(
              select 1 from knowledge_documents f
               where f.id=r.from_document_id and f.vault_id=$2
            )
            and exists(
              select 1 from knowledge_documents t
               where t.id=r.to_document_id and t.vault_id=$2
            )
       )
    union all
    select 'REVIEW_AGE_EXCEEDED',d.id::text,d.stale_after::text
      from knowledge_documents d
     where d.space_id=$1 and d.vault_id=$2
       and d.lifecycle in ('ACTIVE','DISPUTED')
       and d.stale_after is not null and d.stale_after < now()
    order by code,resource_id
    `,
    [spaceId, vaultId],
  );
  const revision = await db.pool.query(
    `
    select coalesce(
      (select corpus_revision from vault_index_revisions where space_id=$1 and vault_id=$2),
      (select current_revision from vaults where space_id=$1 and id=$2),
      'unknown'
    ) revision
    `,
    [spaceId, vaultId],
  );
  const status = findings.rowCount ? "FINDINGS" : "PASSED";
  const inserted = await db.pool.query<{ id: string }>(
    `
    insert into knowledge_lint_runs(space_id,vault_id,trigger,corpus_revision,status,findings)
    values($1,$2,$3,$4,$5,$6::jsonb) returning id
    `,
    [
      spaceId,
      vaultId,
      trigger,
      String(revision.rows[0]?.revision ?? "unknown"),
      status,
      JSON.stringify(findings.rows),
    ],
  );
  return {
    id: String(inserted.rows[0]?.id),
    spaceId,
    vaultId,
    trigger,
    status,
    corpusRevision: String(revision.rows[0]?.revision ?? "unknown"),
    findings: findings.rows,
  };
}
