import type { Postgres } from "./index.js";

type Row = Record<string, unknown>;

/** The spaces and vaults a knowledge or source read is authorized for. */
export interface KnowledgeReadScope {
  spaces: readonly string[];
  vaultIds: readonly string[];
}

/** Corpus, job, review, vault and index totals of the authorized vaults. */
export interface KnowledgeStatusCounts {
  documents: number;
  units: number;
  relations: number;
  sources: number;
  jobs: Row[];
  reviews: Row[];
  vaults: Row[];
  indexes: Row[];
}

/** Reads the status totals of the authorized vaults concurrently. */
export async function readKnowledgeStatusCounts(
  db: Postgres,
  scope: KnowledgeReadScope,
): Promise<KnowledgeStatusCounts> {
  const [documents, units, relations, sources, jobs, reviews, vault, indexes] =
    await Promise.all([
      db.pool.query<{ count: number }>(
        "select count(*)::int count from knowledge_documents where space_id=any($1::uuid[]) and vault_id=any($2::uuid[])",
        [scope.spaces, scope.vaultIds],
      ),
      db.pool.query<{ count: number }>(
        `select count(*)::int count
             from knowledge_units u
             join vault_index_revisions i
               on i.space_id=u.space_id and i.vault_id=u.vault_id
              and i.lexical_revision=u.corpus_revision
            where u.space_id=any($1::uuid[]) and u.vault_id=any($2::uuid[])`,
        [scope.spaces, scope.vaultIds],
      ),
      db.pool.query<{ count: number }>(
        "select count(*)::int count from knowledge_relations r join knowledge_documents f on f.id=r.from_document_id and f.space_id=r.space_id join knowledge_documents t on t.id=r.to_document_id and t.space_id=r.space_id and t.vault_id=f.vault_id where r.space_id=any($1::uuid[]) and f.vault_id=any($2::uuid[])",
        [scope.spaces, scope.vaultIds],
      ),
      db.pool.query<{ count: number }>(
        "select count(*)::int count from sources where space_id=any($1::uuid[]) and vault_id=any($2::uuid[])",
        [scope.spaces, scope.vaultIds],
      ),
      db.pool.query<Row>(
        "select state, count(*)::int count from ingest_jobs where space_id=any($1::uuid[]) and vault_id=any($2::uuid[]) group by state order by state",
        [scope.spaces, scope.vaultIds],
      ),
      db.pool.query<Row>(
        "select status, count(*)::int count from reviews where space_id=any($1::uuid[]) and vault_id=any($2::uuid[]) group by status order by status",
        [scope.spaces, scope.vaultIds],
      ),
      db.pool.query<Row>(
        "select id,vault_key,name,read_only,current_revision,last_imported_at from vaults where id=any($1::uuid[]) order by vault_key",
        [scope.vaultIds],
      ),
      db.pool.query<Row>(
        "select * from vault_index_revisions where vault_id=any($1::uuid[]) order by vault_id",
        [scope.vaultIds],
      ),
    ]);
  return {
    documents: documents.rows[0]?.count ?? 0,
    units: units.rows[0]?.count ?? 0,
    relations: relations.rows[0]?.count ?? 0,
    sources: sources.rows[0]?.count ?? 0,
    jobs: jobs.rows,
    reviews: reviews.rows,
    vaults: vault.rows,
    indexes: indexes.rows,
  };
}

/** The newest context pack matching an id, external id, title or alias. */
export async function findContextPackDocuments(
  db: Postgres,
  input: { id: string } & KnowledgeReadScope,
): Promise<Row[]> {
  const result = await db.pool.query<Row>(
    `
        select id,space_id,vault_id,external_id,path,title,current_revision,body_cache body,frontmatter,aliases
          from knowledge_documents
         where space_id=any($2::uuid[])
           and vault_id=any($3::uuid[])
           and (layer='context-pack' or type='context-pack')
           and (id::text=$1 or external_id=$1 or lower(title)=lower($1)
                or exists(select 1 from unnest(aliases) a where lower(a)=lower($1)))
         order by updated_at desc limit 1
        `,
    [input.id, input.spaces, input.vaultIds],
  );
  return result.rows;
}

/** Up to two documents whose id or external id matches, newest first. */
export async function findKnowledgeDocuments(
  db: Postgres,
  input: { id: string } & KnowledgeReadScope,
): Promise<Row[]> {
  const result = await db.pool.query<Row>(
    `
        select id, space_id, vault_id, external_id, path, title, type, lifecycle, trust_tier, layer,
               current_revision, body_cache body, frontmatter, aliases, content_hash,
               token_estimate, updated_at
          from knowledge_documents
         where (id::text = $1 or external_id = $1)
           and space_id=any($2::uuid[]) and vault_id=any($3::uuid[])
         order by updated_at desc
         limit 2
        `,
    [input.id, input.spaces, input.vaultIds],
  );
  return result.rows;
}

/** The incoming and outgoing relations of a document within its vault. */
export async function readDocumentRelations(
  db: Postgres,
  input: { documentId: unknown; spaceId: unknown; vaultId: unknown },
): Promise<Row[]> {
  const relations = await db.pool.query<Row>(
    `
        select r.relation_type, r.provenance,
               case when r.from_document_id = $1 then 'outgoing' else 'incoming' end direction,
               other.id, other.external_id, other.path, other.title, other.type, other.trust_tier
         from knowledge_relations r
          join knowledge_documents other
            on other.id = case when r.from_document_id = $1 then r.to_document_id else r.from_document_id end
         where (r.from_document_id = $1 or r.to_document_id = $1)
           and r.space_id=$2 and other.space_id=$2
           and other.vault_id=$3
         order by r.relation_type, other.path
        `,
    [input.documentId, input.spaceId, input.vaultId],
  );
  return relations.rows;
}

/** A document with one of its units, for a bounded window read. */
export async function readDocumentUnitWindowRows(
  db: Postgres,
  input: { documentId: string; unitId: string } & KnowledgeReadScope,
): Promise<Row[]> {
  const result = await db.pool.query<Row>(
    `
        select d.id, d.space_id, d.vault_id, d.path, d.title, d.lifecycle,
               d.trust_tier, d.body_cache body, u.id unit_id, u.heading_path,
               u.locator
          from knowledge_documents d
          join knowledge_units u on u.document_id=d.id and u.id::text=$2
         where d.id::text=$1
           and d.space_id=any($3::uuid[]) and d.vault_id=any($4::uuid[])
        `,
    [input.documentId, input.unitId, input.spaces, input.vaultIds],
  );
  return result.rows;
}

/** Up to two documents whose id or external id matches, for evidence reads. */
export async function findEvidenceDocuments(
  db: Postgres,
  input: { id: string } & KnowledgeReadScope,
): Promise<Row[]> {
  const document = await db.pool.query<Row>(
    "select id, space_id, vault_id, external_id, path from knowledge_documents where (id::text = $1 or external_id = $1) and space_id=any($2::uuid[]) and vault_id=any($3::uuid[]) limit 2",
    [input.id, input.spaces, input.vaultIds],
  );
  return document.rows;
}

/** The source and evidence documents a document relates to. */
export async function readDocumentEvidenceRelations(
  db: Postgres,
  input: { documentId: unknown; spaceId: unknown; vaultId: unknown },
): Promise<Row[]> {
  const result = await db.pool.query<Row>(
    `
        select r.relation_type, r.provenance, d.id, d.external_id, d.path, d.title,
               d.type, d.trust_tier, d.current_revision
          from knowledge_relations r
          join knowledge_documents d on d.id = r.to_document_id
         where r.from_document_id = $1
           and r.space_id=$2 and d.space_id=$2 and d.vault_id=$3
           and (d.layer in ('source','resource') or d.type like '%evidence%')
         order by d.path
        `,
    [input.documentId, input.spaceId, input.vaultId],
  );
  return result.rows;
}

/** The evidence locators of a document with their sources. */
export async function readDocumentEvidenceLocators(
  db: Postgres,
  input: { documentId: unknown; vaultId: unknown; spaceId: unknown },
): Promise<Row[]> {
  const locators = await db.pool.query<Row>(
    `
        select e.id,e.locator,e.content_hash,e.excerpt,e.review_status,
               s.id source_id,s.title source_title,s.sha256 source_sha256
          from document_evidence de
          join evidence e on e.id=de.evidence_id
          join sources s on s.id=e.source_id
         where de.document_id=$1
           and e.space_id=$3 and e.vault_id=$2
           and s.space_id=$3 and s.vault_id=$2
         order by e.created_at
        `,
    [input.documentId, input.vaultId, input.spaceId],
  );
  return locators.rows;
}

/** The document an impact traversal starts from. */
export async function findImpactSeedDocuments(
  db: Postgres,
  input: { id: string } & KnowledgeReadScope,
): Promise<Row[]> {
  const seed = await db.pool.query<Row>(
    "select id, space_id, vault_id, external_id, path, title from knowledge_documents where (id::text = $1 or external_id = $1) and space_id=any($2::uuid[]) and vault_id=any($3::uuid[]) limit 1",
    [input.id, input.spaces, input.vaultIds],
  );
  return seed.rows;
}

/**
 * Up to 500 documents reachable from a seed through current relations, to
 * the given depth, under the given path prefixes.
 */
export async function readDownstreamImpact(
  db: Postgres,
  input: {
    seedDocumentId: unknown;
    depth: number;
    spaceId: unknown;
    vaultId: unknown;
    pathPrefixes: readonly string[];
  },
): Promise<Row[]> {
  const result = await db.pool.query<Row>(
    `
        with recursive impact(depth, from_id, to_id, relation_type, trail) as (
          select 1, r.from_document_id, r.to_document_id, r.relation_type,
                 array[r.from_document_id, r.to_document_id]
            from knowledge_relations r
           where r.from_document_id = $1
             and r.space_id=$3
             and exists (
               select 1 from knowledge_documents edge_from
                where edge_from.id=r.from_document_id
                   and edge_from.space_id=$3 and edge_from.vault_id=$4
                   and edge_from.lifecycle in ('ACTIVE','DISPUTED')
                   and edge_from.refresh_status not in ('STALE_BLOCKED','INVALID')
                   and exists (
                     select 1 from unnest($5::text[]) allowed(path_prefix)
                      where allowed.path_prefix=''
                         or edge_from.path=allowed.path_prefix
                         or starts_with(edge_from.path,allowed.path_prefix || '/')
                   )
             )
             and exists (
               select 1 from knowledge_documents edge_to
                where edge_to.id=r.to_document_id
                   and edge_to.space_id=$3 and edge_to.vault_id=$4
                   and edge_to.lifecycle in ('ACTIVE','DISPUTED')
                   and edge_to.refresh_status not in ('STALE_BLOCKED','INVALID')
                   and exists (
                     select 1 from unnest($5::text[]) allowed(path_prefix)
                      where allowed.path_prefix=''
                         or edge_to.path=allowed.path_prefix
                         or starts_with(edge_to.path,allowed.path_prefix || '/')
                   )
             )
          union all
          select i.depth + 1, r.from_document_id, r.to_document_id, r.relation_type,
                 i.trail || r.to_document_id
            from impact i
            join knowledge_relations r on r.from_document_id = i.to_id
           where r.space_id=$3 and i.depth < $2
             and not r.to_document_id = any(i.trail)
             and exists (
               select 1 from knowledge_documents edge_from
                where edge_from.id=r.from_document_id
                   and edge_from.space_id=$3 and edge_from.vault_id=$4
                   and edge_from.lifecycle in ('ACTIVE','DISPUTED')
                   and edge_from.refresh_status not in ('STALE_BLOCKED','INVALID')
                   and exists (
                     select 1 from unnest($5::text[]) allowed(path_prefix)
                      where allowed.path_prefix=''
                         or edge_from.path=allowed.path_prefix
                         or starts_with(edge_from.path,allowed.path_prefix || '/')
                   )
             )
             and exists (
               select 1 from knowledge_documents edge_to
                where edge_to.id=r.to_document_id
                   and edge_to.space_id=$3 and edge_to.vault_id=$4
                   and edge_to.lifecycle in ('ACTIVE','DISPUTED')
                   and edge_to.refresh_status not in ('STALE_BLOCKED','INVALID')
                   and exists (
                     select 1 from unnest($5::text[]) allowed(path_prefix)
                      where allowed.path_prefix=''
                         or edge_to.path=allowed.path_prefix
                         or starts_with(edge_to.path,allowed.path_prefix || '/')
                   )
             )
        )
        select distinct i.depth, i.relation_type, d.id, d.external_id, d.path, d.title, d.type
          from impact i
          join knowledge_documents d on d.id = i.to_id
         where d.space_id=$3 and d.vault_id=$4
         order by i.depth, d.path
         limit 500
        `,
    [
      input.seedDocumentId,
      input.depth,
      input.spaceId,
      input.vaultId,
      input.pathPrefixes,
    ],
  );
  return result.rows;
}

/** The authorized vaults with their latest import run. */
export async function listVaultsWithLatestImport(
  db: Postgres,
  scope: KnowledgeReadScope,
): Promise<Row[]> {
  const result = await db.pool.query<Row>(
    `
        select v.id, v.space_id, v.vault_key, v.name, v.visibility,
               v.git_repository, v.default_branch,
               v.local_path, v.content_roots, v.source_roots, v.schema_profile,
               v.eval_pack, v.retrieval_config, v.permissions, v.enabled,
               v.read_only, v.current_revision, v.last_imported_at,
               r.status import_status, r.metrics,
               case when c.design is not null
                      then jsonb_build_object('design',c.design)
                    when c.vault_id is not null
                      then jsonb_build_object('image',
                             floor(extract(epoch from c.updated_at)*1000)::bigint::text)
               end cover
          from vaults v
          left join vault_covers c on c.vault_id=v.id
          left join lateral (
            select status, metrics from vault_import_runs
             where vault_id = v.id order by started_at desc limit 1
          ) r on true
         where v.space_id=any($1::uuid[]) and v.id=any($2::uuid[])
         order by v.created_at
        `,
    [scope.spaces, scope.vaultIds],
  );
  return result.rows;
}

/** Up to 5,000 documents of a vault whose path or title contains a filter. */
export async function listVaultDocuments(
  db: Postgres,
  input: { spaces: readonly string[]; vaultId: string; filter: string },
): Promise<Row[]> {
  const result = await db.pool.query<Row>(
    `
        select d.id,d.space_id,d.vault_id,d.path,d.title,d.type,d.lifecycle,
               d.trust_tier,d.current_revision,d.token_estimate,d.updated_at,
               s.media_type
          from knowledge_documents d
          left join sources s on s.vault_id=d.vault_id
                and s.id::text=d.frontmatter->>'source_id'
         where d.space_id=any($1::uuid[]) and d.vault_id=$2
           and d.lifecycle<>'DELETED_TOMBSTONE'
           and ($3='' or position(lower($3) in lower(d.path))>0
                or position(lower($3) in lower(d.title))>0)
         order by d.path
         limit 5000
        `,
    [input.spaces, input.vaultId, input.filter],
  );
  return result.rows;
}

/** Relation counts by type and the orphan document count. */
export async function readGraphSummary(
  db: Postgres,
  scope: KnowledgeReadScope,
): Promise<{ byRelationType: Row[]; orphanDocuments: number }> {
  const result = await db.pool.query<Row>(
    `
        select r.relation_type, count(*)::int edges
          from knowledge_relations r
          join knowledge_documents d on d.id=r.from_document_id
         where r.space_id=any($1::uuid[])
           and d.space_id=any($1::uuid[])
           and d.vault_id=any($2::uuid[])
           and exists (
             select 1 from knowledge_documents target
              where target.id=r.to_document_id
                and target.space_id=r.space_id
                and target.vault_id=d.vault_id
           )
         group by r.relation_type order by edges desc
        `,
    [scope.spaces, scope.vaultIds],
  );
  const orphans = await db.pool.query<{ count: number }>(
    `
        select count(*)::int count from knowledge_documents d
         where d.space_id=any($1::uuid[]) and d.vault_id=any($2::uuid[])
           and not exists (
           select 1 from knowledge_relations r
            where r.space_id=d.space_id
              and exists (
                select 1 from knowledge_documents from_doc
                 where from_doc.id=r.from_document_id
                   and from_doc.space_id=d.space_id
                   and from_doc.vault_id=d.vault_id
              )
              and exists (
                select 1 from knowledge_documents to_doc
                 where to_doc.id=r.to_document_id
                   and to_doc.space_id=d.space_id
                   and to_doc.vault_id=d.vault_id
              )
              and (r.from_document_id = d.id or r.to_document_id = d.id)
         )
        `,
    [scope.spaces, scope.vaultIds],
  );
  return {
    byRelationType: result.rows,
    orphanDocuments: orphans.rows[0]?.count ?? 0,
  };
}

/** The latest sources of the authorized vaults. */
export async function listRecentSources(
  db: Postgres,
  scope: KnowledgeReadScope,
): Promise<Row[]> {
  const result = await db.pool.query<Row>(
    `
        select id,space_id,vault_id,title,media_type,sha256,byte_size,status,metadata,created_at
          from sources where space_id=any($1::uuid[]) and vault_id=any($2::uuid[])
         order by created_at desc limit 5000
        `,
    [scope.spaces, scope.vaultIds],
  );
  return result.rows;
}

/** A source with the identity fields of its latest document artifact. */
export interface SourceArtifactIntegrityRow {
  source_id: string;
  source_sha256: string;
  source_media_type: string | null;
  artifact_source_hash: string;
  extractor: string;
  extractor_version: string;
  configuration_hash: string | null;
  structured_content_hash: string | null;
  document_artifact: unknown;
  source_markdown: string | null;
  source_markdown_hash: string | null;
  source_markdown_renderer_version: string | null;
}

/** The latest document artifact of an active source, when it is `artifactId`. */
export async function readLatestSourceDocumentArtifact(
  db: Postgres,
  input: { sourceId: string; artifactId: string } & KnowledgeReadScope,
): Promise<(SourceArtifactIntegrityRow & { artifact_id: string }) | undefined> {
  const result = await db.pool.query<
    SourceArtifactIntegrityRow & { artifact_id: string }
  >(
    `
        select s.id source_id,s.sha256 source_sha256,
               s.media_type source_media_type,
               a.id artifact_id,a.source_hash artifact_source_hash,
               a.extractor,a.extractor_version,a.configuration_hash,
               a.structured_content_hash,a.document_artifact,a.source_markdown,
               a.source_markdown_hash,a.source_markdown_renderer_version
          from sources s join source_artifacts a on a.source_id=s.id
          join vaults v on v.id=s.vault_id and v.enabled
         where s.id=$1 and a.id=$2 and a.kind='document-artifact'
           and s.status='ACTIVE'
           and a.id=(select recent.id from source_artifacts recent
                     where recent.source_id=s.id and recent.kind='document-artifact'
                     order by recent.created_at desc,recent.id desc limit 1)
           and s.space_id=any($3::uuid[]) and s.vault_id=any($4::uuid[])
        `,
    [input.sourceId, input.artifactId, input.spaces, input.vaultIds],
  );
  return result.rows[0];
}

/** The same artifact identity read, for a source-unit page. */
export async function readSourceUnitArtifact(
  db: Postgres,
  input: { sourceId: string; artifactId: string } & KnowledgeReadScope,
): Promise<SourceArtifactIntegrityRow | undefined> {
  const current = await db.pool.query<SourceArtifactIntegrityRow>(
    "select s.id source_id,s.sha256 source_sha256," +
      "s.media_type source_media_type,a.source_hash artifact_source_hash," +
      "a.extractor,a.extractor_version,a.configuration_hash," +
      "a.structured_content_hash,a.document_artifact," +
      "a.source_markdown,a.source_markdown_hash," +
      "a.source_markdown_renderer_version " +
      "from sources s join source_artifacts a on a.source_id=s.id " +
      "join vaults v on v.id=s.vault_id and v.enabled " +
      "where s.id=$1 and a.id=$2 and a.kind='document-artifact' " +
      "and s.status='ACTIVE' " +
      "and a.id=(select recent.id from source_artifacts recent " +
      "where recent.source_id=s.id and recent.kind='document-artifact' " +
      "order by recent.created_at desc,recent.id desc limit 1) " +
      "and s.space_id=any($3::uuid[]) and s.vault_id=any($4::uuid[])",
    [input.sourceId, input.artifactId, input.spaces, input.vaultIds],
  );
  return current.rows[0];
}

/** One projected unit of a source's Markdown. */
export interface SourceProjectionUnitRow {
  unit_key: string;
  parent_unit_key: string | null;
  unit_type: string;
  heading_path: string[];
  body: string;
  body_sha256: string;
  source_span_sha256: string;
  locator: Record<string, unknown>;
  structural_order: number;
}

/** The identity of a source's projected Markdown. */
export interface SourceProjectionIdentity {
  artifactId: string;
  sourceId: string;
  sourceSha256: string;
  markdownSha256: string;
}

/** One page of projected units, ranked by a lexical query when given. */
export async function readSourceProjectionUnits(
  db: Postgres,
  input: SourceProjectionIdentity & {
    limit: number;
    offset: number;
    queryTerms: string | null;
  },
): Promise<SourceProjectionUnitRow[]> {
  const result = await db.pool.query<SourceProjectionUnitRow>(
    "select u.unit_key,u.parent_unit_key,u.unit_type,u.heading_path," +
      "u.body,u.body_sha256,u.source_span_sha256,u.locator,u.structural_order " +
      "from source_projection_units u " +
      "join source_artifacts a on a.id=u.source_artifact_id " +
      "join sources s on s.id=a.source_id " +
      "where u.source_artifact_id=$1 and u.source_id=$2 " +
      "and u.source_sha256=$3 and u.markdown_sha256=$4 " +
      "and a.source_hash=$3 and a.source_markdown_hash=$4 " +
      "and s.sha256=$3 and s.status='ACTIVE' " +
      "and ($7::text is null or " +
      "akp_search_vector(u.body) @@ to_tsquery('simple',akp_search_text($7))) " +
      "order by " +
      "case when $7::text is null then 0 else " +
      "ts_rank_cd(akp_search_vector(u.body),to_tsquery('simple',akp_search_text($7))) end desc," +
      "u.structural_order,u.unit_key limit $5 offset $6",
    [
      input.artifactId,
      input.sourceId,
      input.sourceSha256,
      input.markdownSha256,
      input.limit,
      input.offset,
      input.queryTerms,
    ],
  );
  return result.rows;
}

/** The number of projected units of a source's Markdown. */
export async function countSourceProjectionUnits(
  db: Postgres,
  input: SourceProjectionIdentity,
): Promise<number> {
  const count = await db.pool.query<{ total: number }>(
    "select count(*)::int total from source_projection_units u " +
      "join source_artifacts a on a.id=u.source_artifact_id " +
      "join sources s on s.id=a.source_id " +
      "where u.source_artifact_id=$1 and u.source_id=$2 " +
      "and u.source_sha256=$3 and u.markdown_sha256=$4 " +
      "and a.source_hash=$3 and a.source_markdown_hash=$4 " +
      "and s.sha256=$3 and s.status='ACTIVE'",
    [
      input.artifactId,
      input.sourceId,
      input.sourceSha256,
      input.markdownSha256,
    ],
  );
  return count.rows[0]?.total ?? 0;
}

/** The number of projected units that match a lexical query. */
export async function countMatchingSourceProjectionUnits(
  db: Postgres,
  input: SourceProjectionIdentity & { queryTerms: string },
): Promise<number> {
  const count = await db.pool.query<{ total: number }>(
    "select count(*)::int total from source_projection_units u " +
      "join source_artifacts a on a.id=u.source_artifact_id " +
      "join sources s on s.id=a.source_id " +
      "where u.source_artifact_id=$1 and u.source_id=$2 " +
      "and u.source_sha256=$3 and u.markdown_sha256=$4 " +
      "and a.source_hash=$3 and a.source_markdown_hash=$4 " +
      "and s.sha256=$3 and s.status='ACTIVE' " +
      "and akp_search_vector(u.body) @@ to_tsquery('simple',akp_search_text($5))",
    [
      input.artifactId,
      input.sourceId,
      input.sourceSha256,
      input.markdownSha256,
      input.queryTerms,
    ],
  );
  return count.rows[0]?.total ?? 0;
}

/** A source of the authorized vaults. */
export async function readScopedSource(
  db: Postgres,
  input: { sourceId: string } & KnowledgeReadScope,
): Promise<Row | undefined> {
  const source = await db.pool.query<Row>(
    `
        select id,space_id,vault_id,title,media_type,sha256,byte_size,status,
               metadata,created_at
          from sources
         where id=$1 and space_id=any($2::uuid[]) and vault_id=any($3::uuid[])
        `,
    [input.sourceId, input.spaces, input.vaultIds],
  );
  return source.rows[0];
}

/** The artifacts of a source within its vault. */
export async function readSourceArtifacts(
  db: Postgres,
  input: { sourceId: string; spaceId: unknown; vaultId: unknown },
): Promise<Row[]> {
  const artifacts = await db.pool.query<Row>(
    "select a.id,a.kind,a.source_hash,a.extractor,a.extractor_version,a.quality,a.metadata,a.created_at from source_artifacts a join sources s on s.id=a.source_id and s.space_id=$2 and s.vault_id=$3 where a.source_id=$1",
    [input.sourceId, input.spaceId, input.vaultId],
  );
  return artifacts.rows;
}

/** The evidence of a source within its vault. */
export async function readSourceEvidence(
  db: Postgres,
  input: { sourceId: string; spaceId: unknown; vaultId: unknown },
): Promise<Row[]> {
  const evidence = await db.pool.query<Row>(
    "select e.id,e.locator,e.content_hash,e.excerpt,e.review_status,e.created_at from evidence e join sources s on s.id=e.source_id and s.space_id=$2 and s.vault_id=$3 where e.source_id=$1 and e.space_id=$2 and e.vault_id=$3",
    [input.sourceId, input.spaceId, input.vaultId],
  );
  return evidence.rows;
}

/** The trust tier of each document, by its id. */
export async function readDocumentTrustTiers(
  db: Postgres,
  documentIds: readonly string[],
): Promise<Map<string, string>> {
  const result = await db.pool.query<{ id: string; trust_tier: string }>(
    "select id, trust_tier from knowledge_documents where id=any($1::uuid[])",
    [documentIds],
  );
  return new Map(result.rows.map((row) => [row.id, row.trust_tier]));
}

/** The documents of its vault that cite a source as evidence. */
export async function readDocumentsCitingSource(
  db: Postgres,
  input: { sourceId: string; vaultId: string },
): Promise<string[]> {
  const result = await db.pool.query<{ document_id: string }>(
    `select distinct de.document_id
       from document_evidence de
       join evidence e on e.id=de.evidence_id
       join knowledge_documents d on d.id=de.document_id
      where e.source_id=$1 and e.vault_id=$2 and d.vault_id=$2
        and d.lifecycle in ('ACTIVE','DISPUTED')
      limit 500`,
    [input.sourceId, input.vaultId],
  );
  return result.rows.map((row) => row.document_id);
}
