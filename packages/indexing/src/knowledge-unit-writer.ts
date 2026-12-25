import { documentArtifactGeneratedSections } from "@akp/contracts";
import type { PostgresPoolClient } from "@akp/postgres";
import {
  parseKnowledgeUnits,
  tableRowLexicalContextByUnitKey,
} from "@akp/retrieval";

/** A document row as every projection path reads it from `knowledge_documents`. */
export interface KnowledgeUnitDocument {
  id: string;
  /** Vault path; every unit locator records it next to its coordinates. */
  path: string;
  title: string;
  body_cache: string;
  lifecycle: string;
  trust_tier: string;
  permissions: Record<string, unknown>;
  frontmatter?: Record<string, unknown> | null;
}

export interface WriteKnowledgeUnitsInput {
  spaceId: string;
  vaultId: string;
  corpusRevision: string;
  /**
   * Revision recorded as the units' document revision. Defaults to the corpus
   * revision; a vault import records the vault's Git revision while its units
   * belong to the vault-scoped projection revision.
   */
  documentRevision?: string;
  /** Every document of the pass, whatever its lifecycle. */
  documents: readonly KnowledgeUnitDocument[];
  /**
   * Source of the publication event that triggered an incremental pass. It
   * attributes the pass's document only when the pass writes exactly one.
   */
  eventSourceId?: string | undefined;
  /**
   * Revision whose recorded attribution a document keeps when neither its
   * frontmatter nor an event names a source. A full rebuild has no event, so
   * it passes the advertised lexical revision: an incremental pass keeps the
   * same attribution for every document its event did not change.
   */
  attributionRevision?: string | null;
}

export interface WriteKnowledgeUnitsResult {
  documentsIndexed: number;
  unitsWritten: number;
}

const ARTIFACT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Documents whose units are removed from retrieval projections. A superseded
 * edition keeps its units (marked SUPERSEDED): it stays embedded and
 * retrievable at its own rank, and removing the supersedes relation restores
 * it without re-indexing.
 */
const UNINDEXED_LIFECYCLES: ReadonlySet<string> = new Set([
  "ARCHIVED",
  "DELETED_TOMBSTONE",
  "INVALID",
]);

/** Lifecycles whose units are written as-is; other units follow their document. */
const LIVE_LIFECYCLES: ReadonlySet<string> = new Set(["ACTIVE", "DISPUTED"]);

interface Attribution {
  sourceIds: string[];
  artifactId: string | null;
}

async function resolveAttribution(
  client: PostgresPoolClient,
  input: WriteKnowledgeUnitsInput,
  indexed: readonly KnowledgeUnitDocument[],
): Promise<Map<string, Attribution>> {
  const attribution = new Map<string, Attribution>();

  // 1. The artifact a document's frontmatter names, when it belongs to a
  //    source of this vault.
  const frontmatterArtifactIds = [
    ...new Set(
      indexed
        .map((document) => document.frontmatter?.source_artifact_id)
        .filter(
          (value): value is string =>
            typeof value === "string" && ARTIFACT_ID.test(value),
        ),
    ),
  ];
  if (frontmatterArtifactIds.length > 0) {
    const artifacts = await client.query<{ id: string; source_id: string }>(
      `
      select a.id,a.source_id
        from source_artifacts a
        join sources s on s.id=a.source_id
       where a.id=any($1::uuid[]) and s.space_id=$2 and s.vault_id=$3
      `,
      [frontmatterArtifactIds, input.spaceId, input.vaultId],
    );
    const sourceByArtifact = new Map(
      artifacts.rows.map((row) => [row.id, row.source_id]),
    );
    for (const document of indexed) {
      const candidate = document.frontmatter?.source_artifact_id;
      const source =
        typeof candidate === "string"
          ? sourceByArtifact.get(candidate)
          : undefined;
      if (typeof candidate === "string" && source) {
        attribution.set(document.id, {
          sourceIds: [source],
          artifactId: candidate,
        });
      }
    }
  }

  // 2. The event's source describes one document. A pass that writes several
  //    (a catch-up or a batch publication) must not attribute all of them to
  //    it; those documents name their own artifact in frontmatter.
  const onlyDocument = indexed.length === 1 ? indexed[0] : undefined;
  if (input.eventSourceId && onlyDocument) {
    const artifact = await client.query<{ id: string }>(
      `
      select a.id from source_artifacts a
       join sources s on s.id=a.source_id
       where a.source_id=$1 and s.space_id=$2 and s.vault_id=$3
       order by a.created_at desc
       limit 1
      `,
      [input.eventSourceId, input.spaceId, input.vaultId],
    );
    const frontmatter = attribution.get(onlyDocument.id);
    attribution.set(onlyDocument.id, {
      sourceIds: frontmatter?.sourceIds ?? [input.eventSourceId],
      artifactId: frontmatter?.artifactId ?? artifact.rows[0]?.id ?? null,
    });
  }

  // 3. Without an event, a document keeps the attribution its units carry at
  //    the given revision, exactly as unchanged documents of an incremental
  //    pass do.
  const unattributed = indexed
    .filter((document) => !attribution.has(document.id))
    .map((document) => document.id);
  if (
    !input.eventSourceId &&
    input.attributionRevision &&
    unattributed.length > 0
  ) {
    const recorded = await client.query<{
      document_id: string;
      source_ids: string[];
      artifact_id: string | null;
    }>(
      `
      select distinct on (document_id) document_id,source_ids,artifact_id
        from knowledge_units
       where space_id=$1 and vault_id=$2 and corpus_revision=$3
         and document_id=any($4::uuid[])
       order by document_id,structural_order,unit_key
      `,
      [input.spaceId, input.vaultId, input.attributionRevision, unattributed],
    );
    for (const row of recorded.rows) {
      attribution.set(row.document_id, {
        sourceIds: row.source_ids,
        artifactId: row.artifact_id,
      });
    }
  }

  // 4. Without an event and without recorded units (a rebuild after the
  //    derived projections were lost), the durable publication record
  //    decides: the source of the last published review that changed only
  //    this document, which is what its publication event carried.
  const unrecorded = indexed
    .filter((document) => !attribution.has(document.id))
    .map((document) => document.id);
  if (!input.eventSourceId && unrecorded.length > 0) {
    const published = await client.query<{
      document_id: string;
      source_id: string;
      artifact_id: string | null;
    }>(
      `
      select distinct on (d.id) d.id document_id,s.id source_id,
             (select a.id from source_artifacts a
               where a.source_id=s.id
               order by a.created_at desc limit 1) artifact_id
        from knowledge_documents d
        join reviews r
          on r.space_id=d.space_id and r.vault_id=d.vault_id
         and r.status='APPROVED' and r.merged_commit is not null
         and jsonb_typeof(r.impact_manifest->'proposedChanges')='array'
         and jsonb_array_length(r.impact_manifest->'proposedChanges')=1
         and 'managed/'||regexp_replace(
               r.impact_manifest->'proposedChanges'->0->>'path',
               '^managed/','','i')=d.path
        join sources s
          on s.id::text=r.impact_manifest->>'sourceId'
         and s.space_id=d.space_id and s.vault_id=d.vault_id
       where d.space_id=$1 and d.vault_id=$2 and d.id=any($3::uuid[])
       order by d.id,coalesce(r.decision_at,r.updated_at) desc,r.id desc
      `,
      [input.spaceId, input.vaultId, unrecorded],
    );
    for (const row of published.rows) {
      attribution.set(row.document_id, {
        sourceIds: [row.source_id],
        artifactId: row.artifact_id,
      });
    }
  }
  return attribution;
}

/**
 * The one writer of `knowledge_units` from document bodies. The incremental
 * indexer, the full space rebuild and the read-only vault import all call it
 * inside their transaction, so the same document state yields the same unit
 * rows: lifecycle filter, source and artifact attribution, permissions,
 * locators (with the document path), structural order, parent units,
 * embedding eligibility and lexical context. The lexical and BM25 columns are
 * generated by the database from these values.
 */
export async function writeKnowledgeUnits(
  client: PostgresPoolClient,
  input: WriteKnowledgeUnitsInput,
): Promise<WriteKnowledgeUnitsResult> {
  const indexed = input.documents.filter(
    (document) => !UNINDEXED_LIFECYCLES.has(document.lifecycle),
  );
  const attribution = await resolveAttribution(client, input, indexed);
  let unitsWritten = 0;
  for (const document of indexed) {
    const units = parseKnowledgeUnits(document.title, document.body_cache, {
      generatedSections: documentArtifactGeneratedSections(
        document.frontmatter,
      ),
    });
    const lexicalContextByUnitKey = tableRowLexicalContextByUnitKey(
      document.title,
      document.body_cache,
    );
    const documentAttribution = attribution.get(document.id);
    const unitIds = new Map<string, string>();
    for (const unit of units) {
      const inserted = await client.query<{ id: string }>(
        `
        insert into knowledge_units(
          document_id,space_id,vault_id,unit_key,unit_type,heading_path,body,
          content_hash,corpus_revision,lifecycle,trust_tier,source_ids,
          token_estimate,parent_unit_id,document_revision,permissions,locator,
          structural_order,container_only,embedding_eligible,artifact_id,
          lexical_context
        ) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,
                 $17::jsonb,$18,$19,$20,$21,$22)
        on conflict(document_id,unit_key,corpus_revision) do update set
          space_id=excluded.space_id,vault_id=excluded.vault_id,
          unit_type=excluded.unit_type,heading_path=excluded.heading_path,
          body=excluded.body,content_hash=excluded.content_hash,
          lifecycle=excluded.lifecycle,trust_tier=excluded.trust_tier,
          source_ids=excluded.source_ids,token_estimate=excluded.token_estimate,
          parent_unit_id=excluded.parent_unit_id,
          document_revision=excluded.document_revision,
          permissions=excluded.permissions,locator=excluded.locator,
          structural_order=excluded.structural_order,
          container_only=excluded.container_only,
          embedding_eligible=excluded.embedding_eligible,
          artifact_id=excluded.artifact_id,
          lexical_context=excluded.lexical_context,updated_at=now()
        returning id
        `,
        [
          document.id,
          input.spaceId,
          input.vaultId,
          unit.unitKey,
          unit.unitType,
          unit.headingPath,
          unit.body,
          unit.contentHash,
          input.corpusRevision,
          document.lifecycle,
          document.trust_tier,
          documentAttribution?.sourceIds ?? [],
          unit.tokenEstimate,
          unit.parentUnitKey ? (unitIds.get(unit.parentUnitKey) ?? null) : null,
          input.documentRevision ?? input.corpusRevision,
          JSON.stringify(document.permissions ?? {}),
          JSON.stringify({ ...unit.locator, path: document.path }),
          unit.structuralOrder,
          unit.containerOnly,
          unit.embeddingEligible,
          documentAttribution?.artifactId ?? null,
          lexicalContextByUnitKey.get(unit.unitKey) ?? "",
        ],
      );
      const unitId = inserted.rows[0]?.id;
      if (!unitId) throw new Error(`Could not index unit ${unit.unitKey}.`);
      unitIds.set(unit.unitKey, unitId);
      unitsWritten += 1;
    }
    // Written again at the same revision (a rebuild after the way of splitting
    // text changed), what the document no longer has must not stay beside it.
    // A unit that a reviewed proposition cites stays, out of every search.
    await client.query(
      `with gone as (
         select u.id,exists (
                  select 1 from reviewed_source_propositions p
                   where p.unit_id=u.id) cited
           from knowledge_units u
          where u.document_id=$1 and u.corpus_revision=$2
            and u.space_id=$4 and u.vault_id=$5
            and not (u.id=any($3::uuid[]))
       ), kept as (
         update knowledge_units u
            set lifecycle='INVALID',embedding_eligible=false,parent_unit_id=null,
                updated_at=now()
           from gone where gone.id=u.id and gone.cited
       )
       delete from knowledge_units u using gone
        where gone.id=u.id and not gone.cited`,
      [
        document.id,
        input.corpusRevision,
        [...unitIds.values()],
        input.spaceId,
        input.vaultId,
      ],
    );
  }
  // Units of every revision follow their document's lifecycle, so earlier
  // snapshots that still back the ACTIVE vector generation agree with it.
  for (const document of input.documents) {
    if (LIVE_LIFECYCLES.has(document.lifecycle)) continue;
    await client.query(
      `update knowledge_units
          set lifecycle=$4,updated_at=now()
        where document_id=$1 and space_id=$2 and vault_id=$3`,
      [document.id, input.spaceId, input.vaultId, document.lifecycle],
    );
  }
  return { documentsIndexed: indexed.length, unitsWritten };
}
