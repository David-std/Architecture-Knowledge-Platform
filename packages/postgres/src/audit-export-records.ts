import type { Postgres } from "./index.js";

/** An enabled vault membership as raw-evidence export checks it. */
export interface AuditExportVaultMembershipRow {
  role: string;
  path_prefix: string | null;
  permissions: unknown;
}

/** The user's enabled memberships of a vault. */
export async function readEnabledVaultMemberships(
  db: Postgres,
  input: { userId: string; vaultId: string },
): Promise<AuditExportVaultMembershipRow[]> {
  const vaultMemberships = await db.pool.query<AuditExportVaultMembershipRow>(
    `select role,path_prefix,permissions
       from vault_memberships
      where user_id=$1 and vault_id=$2 and enabled=true`,
    [input.userId, input.vaultId],
  );
  return vaultMemberships.rows;
}

/** One evidence item with its source object and citing document paths. */
export interface RawEvidenceRow {
  id: string;
  vault_id: string;
  space_id: string;
  source_id: string;
  artifact_id: string | null;
  locator: unknown;
  source_sha256: string;
  artifact_source_hash: string | null;
  object_key: string;
  byte_size: number | string;
  media_type: string | null;
  document_paths: string[];
}

/**
 * Up to two newest evidence items of a vault, by evidence id and/or by a
 * locator the stored locator must contain.
 */
export async function selectRawEvidence(
  db: Postgres,
  vault: { id: string; space_id: string },
  selector: { evidenceId?: string; locator?: unknown },
): Promise<RawEvidenceRow[]> {
  const values: unknown[] = [vault.id, vault.space_id];
  const predicates = [
    "e.vault_id=$1",
    "e.space_id=$2",
    "s.vault_id=$1",
    "s.space_id=$2",
  ];
  if (selector.evidenceId) {
    values.push(selector.evidenceId);
    predicates.push(`e.id=$${values.length}::uuid`);
  }
  if (selector.locator) {
    values.push(JSON.stringify(selector.locator));
    predicates.push(`e.locator @> $${values.length}::jsonb`);
  }
  const result = await db.pool.query<RawEvidenceRow>(
    `
    select e.id,e.vault_id,e.space_id,e.source_id,e.artifact_id,e.locator,
           s.sha256 source_sha256, s.object_key, s.byte_size, s.media_type,
           sa.source_hash artifact_source_hash,
           coalesce(array_agg(distinct d.path) filter (where d.path is not null), '{}') document_paths
      from evidence e
      join sources s on s.id=e.source_id
      left join source_artifacts sa on sa.id=e.artifact_id
      left join document_evidence de on de.evidence_id=e.id
      left join knowledge_documents d
        on d.id=de.document_id and d.space_id=e.space_id and d.vault_id=e.vault_id
     where ${predicates.join(" and ")}
     group by e.id,e.vault_id,e.space_id,e.source_id,e.artifact_id,e.locator,
              s.sha256,s.object_key,s.byte_size,s.media_type,sa.source_hash
     order by e.created_at desc
     limit 2
    `,
    values,
  );
  return result.rows;
}

/** A vault's revision, index revisions and record counts. */
export async function readVaultExportManifest(
  db: Postgres,
  input: { vaultId: string; spaceId: string },
): Promise<Record<string, unknown> | undefined> {
  const result = await db.pool.query<Record<string, unknown>>(
    `select v.current_revision,
                i.corpus_revision,i.lexical_revision,i.vector_revision,
                i.graph_revision,i.context_pack_revision,i.status,
                (select count(*) from sources s where s.vault_id=v.id) sources,
                (select count(*) from knowledge_documents d where d.vault_id=v.id) documents,
                (select count(*) from evidence e where e.vault_id=v.id) evidence,
                (select count(*) from context_packets p where p.vault_id=v.id) packets,
                (select count(*) from knowledge_relations r
                   join knowledge_documents d on d.id=r.from_document_id
                  where d.vault_id=v.id) relations
           from vaults v
           left join vault_index_revisions i on i.vault_id=v.id and i.space_id=v.space_id
          where v.id=$1 and v.space_id=$2`,
    [input.vaultId, input.spaceId],
  );
  return result.rows[0];
}

/** Row limits of an audit export bundle. */
export interface AuditExportRecordLimits {
  sources: number;
  documents: number;
  relations: number;
  evidence: number;
  contradictions: number;
  contradictionMembers: number;
}

/** The bounded record samples an audit export bundle carries. */
export interface AuditExportRecords {
  index: Record<string, unknown> | undefined;
  sources: Record<string, unknown>[];
  documents: Record<string, unknown>[];
  relations: Record<string, unknown>[];
  evidence: Record<string, unknown>[];
  lintRuns: Record<string, unknown>[];
  schemaRuns: Record<string, unknown>[];
  errors: Record<string, unknown>[];
  evalRuns: Record<string, unknown>[];
  contradictions: Record<string, unknown>[];
  packets: Record<string, unknown>[];
}

/** Reads every record sample of a vault's audit export, concurrently. */
export async function readAuditExportRecords(
  db: Postgres,
  vault: { id: string; space_id: string },
  rowLimits: AuditExportRecordLimits,
): Promise<AuditExportRecords> {
  type Row = Record<string, unknown>;
  const [
    indexResult,
    sources,
    documents,
    relations,
    evidence,
    lintRuns,
    schemaRuns,
    errors,
    evalRuns,
    contradictions,
    packets,
  ] = await Promise.all([
    db.pool.query<Row>(
      `select corpus_revision,lexical_revision,vector_revision,graph_revision,
                  context_pack_revision,retrieval_configuration_version,status,
                  warnings,updated_at from vault_index_revisions
            where space_id=$1 and vault_id=$2`,
      [vault.space_id, vault.id],
    ),
    db.pool.query<Row>(
      `select id,title,media_type,sha256,byte_size,status,created_at
             from sources where space_id=$1 and vault_id=$2
            order by id limit $3`,
      [vault.space_id, vault.id, rowLimits.sources],
    ),
    db.pool.query<Row>(
      `select id,path,title,type,lifecycle,trust_tier,current_revision,
                  external_id,aliases,layer,content_hash,token_estimate,
                  last_verified_at,verified_against_revision,freshness_policy,
                  stale_after,invalidated_by,stale_reason,refresh_status,updated_at
             from knowledge_documents
            where space_id=$1 and vault_id=$2
            order by id limit $3`,
      [vault.space_id, vault.id, rowLimits.documents],
    ),
    db.pool.query<Row>(
      `select r.id,r.from_document_id,r.to_document_id,r.relation_type,
                  r.weight,r.provenance from knowledge_relations r
             join knowledge_documents f on f.id=r.from_document_id
             join knowledge_documents t on t.id=r.to_document_id
            where r.space_id=$1 and f.vault_id=$2 and t.vault_id=$2
            order by r.id limit $3`,
      [vault.space_id, vault.id, rowLimits.relations],
    ),
    db.pool.query<Row>(
      `select id,source_id,artifact_id,locator,content_hash,review_status,created_at
             from evidence where space_id=$1 and vault_id=$2
            order by id limit $3`,
      [vault.space_id, vault.id, rowLimits.evidence],
    ),
    db.pool.query<Row>(
      `select id,trigger,corpus_revision,status,findings,created_at
             from knowledge_lint_runs where space_id=$1 and vault_id=$2
            order by created_at desc limit 50`,
      [vault.space_id, vault.id],
    ),
    db.pool.query<Row>(
      `select id,candidate_version,candidate_hash,corpus_revision,
                  affected_document_count,compatibility_status,
                  corpus_fingerprint_before,corpus_fingerprint_after,created_at
             from schema_dry_runs where space_id=$1 and vault_id=$2
            order by created_at desc limit 50`,
      [vault.space_id, vault.id],
    ),
    db.pool.query<Row>(
      `select id,error_type,status,root_cause,correction,regression_reference,
                  verification_result,created_at,resolved_at from error_book
            where space_id=$1 and vault_id=$2 order by created_at desc limit 500`,
      [vault.space_id, vault.id],
    ),
    db.pool.query<Row>(
      `select id,corpus_revision,eval_pack,retrieval_config,
                  metrics-'results' metrics,status,created_at from eval_runs
            where space_id=$1 and vault_id=$2 order by created_at desc limit 50`,
      [vault.space_id, vault.id],
    ),
    db.pool.query<Row>(
      `
          with limited_clusters as (
            select id,topic,status,resolution,created_at,updated_at
              from contradiction_clusters
             where space_id=$1 and vault_id=$2
             order by id
             limit $3
          )
          select c.id,c.topic,c.status,c.resolution,c.created_at,c.updated_at,
                 coalesce(m.members,'[]'::jsonb) members
            from limited_clusters c
            left join lateral (
              select jsonb_agg(
                       jsonb_build_object(
                         'document_id',member.document_id,
                         'authority',member.authority,
                         'scope',member.scope
                       )
                       order by member.document_id
                     ) members
                from (
                  select document_id,authority,scope
                    from contradiction_members
                   where cluster_id=c.id
                   order by document_id
                   limit $4
                ) member
            ) m on true
           order by c.id
          `,
      [
        vault.space_id,
        vault.id,
        rowLimits.contradictions,
        rowLimits.contradictionMembers,
      ],
    ),
    db.pool.query<Row>(
      `select id,corpus_revision,packet_hash,scope,packet,created_at
             from context_packets where space_id=$1 and vault_id=$2
            order by created_at desc limit 20`,
      [vault.space_id, vault.id],
    ),
  ]);
  return {
    index: indexResult.rows[0],
    sources: sources.rows,
    documents: documents.rows,
    relations: relations.rows,
    evidence: evidence.rows,
    lintRuns: lintRuns.rows,
    schemaRuns: schemaRuns.rows,
    errors: errors.rows,
    evalRuns: evalRuns.rows,
    contradictions: contradictions.rows,
    packets: packets.rows,
  };
}
