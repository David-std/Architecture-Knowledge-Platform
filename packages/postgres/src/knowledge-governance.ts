import type { Postgres } from "./index.js";
import { withPostgresTransaction } from "./transactions.js";

type Row = Record<string, unknown>;

/** The newest document of the given spaces whose id or external id matches. */
export async function readGovernedDocument(
  db: Postgres,
  input: { id: string; spaceIds: readonly string[] },
): Promise<Row | undefined> {
  const result = await db.pool.query<Row>(
    `
    select id,space_id,vault_id,external_id,path,title,current_revision,refresh_status
      from knowledge_documents
     where (id::text=$1 or external_id=$1) and space_id=any($2::uuid[])
     order by updated_at desc limit 1
    `,
    [input.id, input.spaceIds],
  );
  return result.rows[0];
}

/** The scope of a source within the given spaces. */
export async function readSourceScope(
  db: Postgres,
  input: { sourceId: string; spaceIds: readonly string[] },
): Promise<{ id: string; space_id: string; vault_id: string } | undefined> {
  const candidate = await db.pool.query<{
    id: string;
    space_id: string;
    vault_id: string;
  }>(
    "select id,space_id,vault_id from sources where id=$1 and space_id=any($2::uuid[])",
    [input.sourceId, input.spaceIds],
  );
  return candidate.rows[0];
}

/** Retires a vault source and records why; undefined when it is not in scope. */
export async function retireSource(
  db: Postgres,
  input: {
    sourceId: string;
    spaceIds: readonly string[];
    vaultId: string;
    metadataJson: string;
  },
): Promise<Row | undefined> {
  const source = await db.pool.query<Row>(
    `
        update sources set status='RETIRED',
               metadata=metadata||$4::jsonb
         where id=$1 and space_id=any($2::uuid[])
           and vault_id=$3
         returning id,space_id,vault_id,sha256,status
        `,
    [input.sourceId, input.spaceIds, input.vaultId, input.metadataJson],
  );
  return source.rows[0];
}

/**
 * Blocks every document derived, directly or downstream, from a retired
 * source; returns the blocked documents.
 */
export async function blockDocumentsDownstreamOfSource(
  db: Postgres,
  input: {
    spaceId: unknown;
    sourceSha256: unknown;
    sourceExternalId: string;
    vaultId: unknown;
  },
): Promise<Row[]> {
  const impacted = await db.pool.query<Row>(
    `
        with recursive seeds(id) as (
          select id from knowledge_documents
           where space_id=$1 and vault_id=$4 and (
             frontmatter->>'source_sha256'=$2 or
             external_id=$3
           )
        ), downstream(id,trail) as (
          select id,array[id] from seeds
          union all
          select r.from_document_id,d.trail||r.from_document_id
            from downstream d
            join knowledge_relations r on r.to_document_id=d.id
            join knowledge_documents child
              on child.id=r.from_document_id
             and child.space_id=$1
             and child.vault_id=$4
           where r.space_id=$1 and not r.from_document_id=any(d.trail)
        )
        update knowledge_documents k
           set refresh_status='STALE_BLOCKED',
               stale_reason='Supporting source was retired',
               updated_at=now()
          from downstream d where k.id=d.id and k.space_id=$1 and k.vault_id=$4
        returning k.id,k.external_id,k.path
        `,
    [input.spaceId, input.sourceSha256, input.sourceExternalId, input.vaultId],
  );
  return impacted.rows;
}

/**
 * Marks a document and up to 12 levels of documents derived from it stale;
 * returns the marked documents with their depth.
 */
export async function invalidateDocumentsDownstream(
  db: Postgres,
  input: {
    seedDocumentId: unknown;
    refreshStatus: string;
    reason: string;
    spaceId: string;
    vaultId: string;
  },
): Promise<Row[]> {
  const impacted = await db.pool.query<Row>(
    `
        with recursive downstream(id,depth,trail) as (
          select $1::uuid,0,array[$1::uuid]
          union all
          select r.from_document_id,d.depth+1,d.trail||r.from_document_id
            from downstream d
            join knowledge_relations r on r.to_document_id=d.id
            join knowledge_documents child
              on child.id=r.from_document_id
             and child.space_id=$4
             and child.vault_id=$5
           where r.space_id=$4 and d.depth < 12 and not r.from_document_id=any(d.trail)
        )
        update knowledge_documents k
           set refresh_status=$2,
               invalidated_by=$1,
               stale_reason=$3,
               updated_at=now()
          from downstream d
         where k.id=d.id and k.space_id=$4 and k.vault_id=$5
         returning k.id,k.external_id,k.path,d.depth
        `,
    [
      input.seedDocumentId,
      input.refreshStatus,
      input.reason,
      input.spaceId,
      input.vaultId,
    ],
  );
  return impacted.rows;
}

/** Records an open stale-claim entry in the error book. */
export async function recordStaleClaimError(
  db: Postgres,
  input: {
    spaceId: string;
    vaultId: unknown;
    reason: string;
    metadataJson: string;
  },
): Promise<void> {
  await db.pool.query(
    `
        insert into error_book(space_id,vault_id,error_type,status,root_cause,metadata)
        values($1,$2,'STALE_CLAIM','OPEN',$3,$4::jsonb)
        `,
    [input.spaceId, input.vaultId, input.reason, input.metadataJson],
  );
}

/** Marks a document verified against its current revision. */
export async function markDocumentVerified(
  db: Postgres,
  input: { documentId: unknown; spaceId: unknown; vaultId: unknown },
): Promise<Row | undefined> {
  const result = await db.pool.query<Row>(
    `
        update knowledge_documents
           set refresh_status='CURRENT',invalidated_by=null,stale_reason=null,
               last_verified_at=now(),verified_against_revision=current_revision,updated_at=now(),
               -- Said to hold, and no open dispute says otherwise.
               lifecycle=case when lifecycle='DISPUTED' and not exists(
                 select 1 from contradiction_members m
                   join contradiction_clusters c on c.id=m.cluster_id
                  where m.document_id=knowledge_documents.id and c.status<>'RESOLVED')
                 then 'ACTIVE' else lifecycle end
         where id=$1 and space_id=$2 and vault_id=$3
         returning id,external_id,refresh_status,last_verified_at
        `,
    [input.documentId, input.spaceId, input.vaultId],
  );
  return result.rows[0];
}

/** The scope and path of the given documents within the given spaces. */
export async function readDocumentScopes(
  db: Postgres,
  input: { documentIds: readonly string[]; spaceIds: readonly string[] },
): Promise<Row[]> {
  const documents = await db.pool.query<Row>(
    `
        select id,space_id,vault_id,path from knowledge_documents
         where id=any($1::uuid[]) and space_id=any($2::uuid[])
        `,
    [input.documentIds, input.spaceIds],
  );
  return documents.rows;
}

/**
 * Opens a contradiction cluster over the documents and marks each of them
 * disputed, in one transaction.
 */
export async function createContradictionCluster(
  db: Postgres,
  input: {
    id: string;
    spaceId: string;
    vaultId: string;
    topic: string;
    documentIds: readonly string[];
    authority: string | null;
    scope: string | null;
  },
): Promise<void> {
  await withPostgresTransaction(db, async (client) => {
    await client.query(
      "insert into contradiction_clusters(id,space_id,vault_id,topic) values($1,$2,$3,$4)",
      [input.id, input.spaceId, input.vaultId, input.topic],
    );
    for (const documentId of input.documentIds) {
      await client.query(
        `
            insert into contradiction_members(cluster_id,document_id,authority,scope)
            values($1,$2,$3,$4)
            `,
        [input.id, documentId, input.authority, input.scope],
      );
      await client.query(
        "update knowledge_documents set lifecycle='DISPUTED' where id=$1 and space_id=$2 and vault_id=$3",
        [documentId, input.spaceId, input.vaultId],
      );
    }
  });
}

/** The contradiction clusters of the given spaces and vaults with members. */
export async function listContradictionClusters(
  db: Postgres,
  input: { spaceIds: readonly string[]; vaultIds: readonly string[] },
): Promise<Row[]> {
  const result = await db.pool.query<Row>(
    `
        select c.*,coalesce(jsonb_agg(jsonb_build_object(
          'documentId',d.id,'externalId',d.external_id,'title',d.title,'authority',m.authority,
          'scope',m.scope
        )) filter(where d.id is not null),'[]'::jsonb) members
          from contradiction_clusters c
          left join contradiction_members m on m.cluster_id=c.id
          left join knowledge_documents d
            on d.id=m.document_id
           and d.space_id=c.space_id
           and d.vault_id=c.vault_id
         where c.space_id=any($1::uuid[])
           and c.vault_id=any($2::uuid[])
         group by c.id order by c.created_at desc
        `,
    [input.spaceIds, input.vaultIds],
  );
  return result.rows;
}

/** A contradiction cluster within the given spaces. */
export async function readContradictionCluster(
  db: Postgres,
  input: { clusterId: string; spaceIds: readonly string[] },
): Promise<Row | undefined> {
  const cluster = await db.pool.query<Row>(
    `
        select id,space_id,vault_id,status from contradiction_clusters
         where id=$1 and space_id=any($2::uuid[])
        `,
    [input.clusterId, input.spaceIds],
  );
  return cluster.rows[0];
}

/** The cluster's members among `documentIds` within the vault, with paths. */
export async function readContradictionMembers(
  db: Postgres,
  input: {
    clusterId: string;
    documentIds: readonly string[];
    spaceId: unknown;
    vaultId: unknown;
  },
): Promise<Row[]> {
  const membership = await db.pool.query<Row>(
    `
          select m.document_id,d.path,d.space_id
            from contradiction_members m
            join knowledge_documents d on d.id=m.document_id
           where m.cluster_id=$1 and m.document_id=any($2::uuid[])
             and d.space_id=$3 and d.vault_id=$4
          `,
    [input.clusterId, input.documentIds, input.spaceId, input.vaultId],
  );
  return membership.rows;
}

/**
 * Applies each document outcome and resolves the contradiction cluster, in
 * one transaction.
 */
export async function resolveContradictionCluster(
  db: Postgres,
  input: {
    clusterId: string;
    resolution: string;
    reviewerId: string | null;
    spaceId: unknown;
    vaultId: unknown;
    outcomes: ReadonlyArray<{ documentId: string; lifecycle: string }>;
  },
): Promise<void> {
  await withPostgresTransaction(db, async (client) => {
    for (const outcome of input.outcomes) {
      await client.query(
        `
            update knowledge_documents
               set lifecycle=$2,
                   refresh_status=case when $2='ACTIVE' then 'CURRENT' else 'INVALID' end,
                   stale_reason=case when $2='ACTIVE' then null else $3 end,
                   updated_at=now()
             where id=$1
               and space_id=$4 and vault_id=$5
          `,
        [
          outcome.documentId,
          outcome.lifecycle,
          input.resolution,
          input.spaceId,
          input.vaultId,
        ],
      );
    }
    await client.query(
      `
          update contradiction_clusters
           set status='RESOLVED',resolution=$2,reviewer_id=$3,updated_at=now()
           where id=$1 and space_id=$4 and vault_id=$5
          `,
      [
        input.clusterId,
        input.resolution,
        input.reviewerId,
        input.spaceId,
        input.vaultId,
      ],
    );
    // Nothing else disputes it: what nobody said otherwise of holds again.
    await client.query(
      `update knowledge_documents d
          set lifecycle='ACTIVE',refresh_status='CURRENT',stale_reason=null,
              updated_at=now()
         from contradiction_members m
        where m.cluster_id=$1 and m.document_id=d.id
          and d.space_id=$2 and d.vault_id=$3 and d.lifecycle='DISPUTED'
          and not exists(
            select 1 from contradiction_members other
              join contradiction_clusters c on c.id=other.cluster_id
             where other.document_id=d.id and c.status<>'RESOLVED')`,
      [input.clusterId, input.spaceId, input.vaultId],
    );
  });
}

/** The enabled vaults among the given spaces and vault ids. */
export async function listEnabledVaultsForLint(
  db: Postgres,
  input: { spaceIds: readonly string[]; vaultIds: readonly string[] },
): Promise<Array<{ id: string; space_id: string }>> {
  const vaults = await db.pool.query<{ id: string; space_id: string }>(
    "select id,space_id from vaults where space_id=any($1::uuid[]) and id=any($2::uuid[]) and enabled=true order by space_id,id",
    [input.spaceIds, input.vaultIds],
  );
  return vaults.rows;
}

/** Every error-book entry of the given spaces and vaults, newest first. */
export async function listErrorBookEntries(
  db: Postgres,
  input: { spaceIds: readonly string[]; vaultIds: readonly string[] },
): Promise<Row[]> {
  const result = await db.pool.query<Row>(
    "select * from error_book where space_id=any($1::uuid[]) and vault_id=any($2::uuid[]) order by created_at desc",
    [input.spaceIds, input.vaultIds],
  );
  return result.rows;
}

/** Every index revision row of the given spaces and vaults. */
export async function listVaultIndexRevisions(
  db: Postgres,
  input: { spaceIds: readonly string[]; vaultIds: readonly string[] },
): Promise<Row[]> {
  const result = await db.pool.query<Row>(
    `select * from vault_index_revisions
          where space_id=any($1::uuid[]) and vault_id=any($2::uuid[]) order by updated_at desc`,
    [input.spaceIds, input.vaultIds],
  );
  return result.rows;
}

/** The import registration of an enabled vault. */
export async function readVaultImportRegistration(
  db: Postgres,
  input: { vaultId: string; spaceId: string },
): Promise<
  | {
      id: string;
      vault_key: string;
      canonical_path: string;
      space_id: string;
      schema_profile: Record<string, unknown>;
    }
  | undefined
> {
  const vault = await db.pool.query<{
    id: string;
    vault_key: string;
    canonical_path: string;
    space_id: string;
    schema_profile: Record<string, unknown>;
  }>(
    "select id,vault_key,canonical_path,space_id,schema_profile from vaults where id=$1 and space_id=$2 and enabled=true",
    [input.vaultId, input.spaceId],
  );
  return vault.rows[0];
}
