import type { Postgres } from "./index.js";
import type { PostgresQueryable } from "./transactions.js";

/** A vault document as a schema dry run inspects it. */
export interface SchemaDryRunDocumentRow extends Record<string, unknown> {
  id: string;
  external_id: string | null;
  path: string;
  type: string;
  lifecycle: string;
  frontmatter: Record<string, unknown>;
  current_revision: string;
}

/** How often each relation type occurs within a vault. */
export interface SchemaDryRunRelationUsageRow {
  relation_type: string;
  relation_count: string | number;
}

/** The consistent corpus snapshot a schema dry run evaluates. */
export interface SchemaDryRunCorpus {
  fingerprint: string;
  documents: SchemaDryRunDocumentRow[];
  relationUsage: SchemaDryRunRelationUsageRow[];
  corpusRevision: string;
}

/** A digest of every document id, content hash and revision of a vault. */
export async function readVaultCorpusFingerprint(
  queryable: PostgresQueryable,
  input: { spaceId: string; vaultId: string },
): Promise<string> {
  const result = await queryable.query<{ fingerprint: string | null }>(
    `
    select encode(digest(coalesce(string_agg(
      id::text||':'||coalesce(content_hash,'')||':'||current_revision,
      '|' order by id
    ),''),'sha256'),'hex') fingerprint
      from knowledge_documents where space_id=$1 and vault_id=$2
    `,
    [input.spaceId, input.vaultId],
  );
  return String(result.rows[0]?.fingerprint ?? "");
}

/**
 * Reads the fingerprint, documents, optionally the relation usage, and the
 * corpus revision of a vault from one read-only repeatable-read snapshot.
 */
export async function readSchemaDryRunCorpus(
  db: Postgres,
  input: { spaceId: string; vaultId: string; includeRelationUsage: boolean },
): Promise<SchemaDryRunCorpus> {
  const { spaceId, vaultId } = input;
  const client = await db.pool.connect();
  try {
    await client.query("begin isolation level repeatable read read only");
    const fingerprint = await readVaultCorpusFingerprint(client, {
      spaceId,
      vaultId,
    });
    const result = await client.query<SchemaDryRunDocumentRow>(
      `
          select id,external_id,path,type,lifecycle,frontmatter,current_revision
            from knowledge_documents where space_id=$1 and vault_id=$2 order by path
          `,
      [spaceId, vaultId],
    );
    let relationUsage: SchemaDryRunRelationUsageRow[] = [];
    if (input.includeRelationUsage) {
      const relations = await client.query<SchemaDryRunRelationUsageRow>(
        `
            select r.relation_type,count(*) relation_count
              from knowledge_relations r
              join knowledge_documents source on source.id=r.from_document_id
              join knowledge_documents target on target.id=r.to_document_id
             where r.space_id=$1
               and source.space_id=$1 and source.vault_id=$2
               and target.space_id=$1 and target.vault_id=$2
             group by r.relation_type
             order by r.relation_type
            `,
        [spaceId, vaultId],
      );
      relationUsage = relations.rows;
    }
    const revision = await client.query<{ revision: string }>(
      `
          select coalesce(
            (select corpus_revision from vault_index_revisions where space_id=$1 and vault_id=$2),
            (select current_revision from vaults where space_id=$1 and id=$2),
            'unknown'
          ) revision
          `,
      [spaceId, vaultId],
    );
    const corpusRevision = String(revision.rows[0]?.revision ?? "unknown");
    await client.query("rollback");
    return {
      fingerprint,
      documents: result.rows,
      relationUsage,
      corpusRevision,
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Records a schema dry run; returns its id and creation time. */
export async function insertSchemaDryRun(
  db: Postgres,
  input: {
    spaceId: string;
    vaultId: string;
    actorId: string;
    candidateVersion: string | undefined;
    candidateHash: string | null;
    corpusRevision: string;
    affectedDocumentCount: number;
    compatibilityStatus: string;
    compatibilityClass: string;
    reportJson: string;
    corpusFingerprintBefore: string;
    corpusFingerprintAfter: string;
  },
): Promise<{ id: string; created_at: Date } | undefined> {
  const inserted = await db.pool.query<{ id: string; created_at: Date }>(
    `
        insert into schema_dry_runs(
          space_id,vault_id,actor_id,candidate_version,candidate_hash,corpus_revision,
          affected_document_count,compatibility_status,compatibility_class,report,
          corpus_fingerprint_before,corpus_fingerprint_after
        ) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12)
        returning id,created_at
        `,
    [
      input.spaceId,
      input.vaultId,
      input.actorId,
      input.candidateVersion,
      input.candidateHash,
      input.corpusRevision,
      input.affectedDocumentCount,
      input.compatibilityStatus,
      input.compatibilityClass,
      input.reportJson,
      input.corpusFingerprintBefore,
      input.corpusFingerprintAfter,
    ],
  );
  return inserted.rows[0];
}
