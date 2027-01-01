import { createHash } from "node:crypto";
import {
  documentsThatMayLeave,
  forgetUnusedVaultServices,
  type Postgres,
} from "@akp/postgres";
import {
  embeddingPassageContext,
  embeddingPassageInputHash,
  embeddingPassageText,
  madeByService,
  LOCAL_MULTILINGUAL_E5_SMALL_DESCRIPTOR,
  SOURCE_E5_PROFILE_SHA256,
  type EmbeddingProvider,
} from "@akp/retrieval";
import {
  EmbeddingGenerationManager,
  configurationHashForDescriptor,
  serializeEmbeddingRuntime,
  type EmbeddingGeneration,
  type EmbeddingGenerationDescriptor,
} from "./embedding-generation.js";

interface EmbeddableUnitRow {
  id: string;
  document_id: string;
  content_hash: string;
  body: string;
  title: string;
  heading_path: string[];
  locator: unknown;
  document_lead: string;
}

interface PreparedEmbeddingUnit extends EmbeddableUnitRow {
  input_hash: string;
  input_text: string;
}

interface GenerationCoverageRow {
  expected: number;
  matching: number;
  stored: number;
}

export interface BuildEmbeddingIndexOptions {
  spaceId: string;
  vaultId: string;
  corpusRevision: string;
  provider: EmbeddingProvider;
  /** Explicit runtime activation; omitted/false leaves a complete READY generation. */
  activate?: boolean;
  batchSize?: number;
  /**
   * Stop after this long and leave the generation BUILDING, so that a caller
   * with other work continues it later. Omitted: build to the end.
   */
  sliceMs?: number;
}

export interface BuildEmbeddingIndexResult {
  generation: EmbeddingGeneration;
  unitCount: number;
  embeddingsReused: number;
  embeddingsCreated: number;
  activated: boolean;
  /** False when the slice ended first; what was written is kept. */
  finished: boolean;
}

function descriptorForProvider(
  provider: EmbeddingProvider,
): EmbeddingGenerationDescriptor {
  return {
    provider: provider.descriptor.provider,
    model: provider.descriptor.model,
    modelRevision: provider.descriptor.modelRevision,
    dimensions: provider.descriptor.dimensions,
    normalization: provider.descriptor.normalization,
    inputStrategy: provider.descriptor.inputStrategy,
    configurationVersion: provider.descriptor.configurationVersion,
    runtime: provider.descriptor.runtime,
    ...(provider.descriptor.configurationHash
      ? { configurationHash: provider.descriptor.configurationHash }
      : {}),
  };
}

function validBatchSize(value: number | undefined): number {
  const batchSize = value ?? 64;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new Error("EMBEDDING_BUILD_BATCH_SIZE_INVALID");
  }
  return batchSize;
}

async function generationCoverage(
  db: Postgres,
  generationId: string,
  options: BuildEmbeddingIndexOptions,
): Promise<GenerationCoverageRow> {
  const result = await db.pool.query<GenerationCoverageRow>(
    `
    select
      (
        select count(*)::int
          from knowledge_units u
          join knowledge_documents d on d.id=u.document_id
         where u.space_id=$2 and u.vault_id=$3 and u.corpus_revision=$4
           and u.embedding_eligible=true
           and u.lifecycle in ('ACTIVE','DISPUTED','SUPERSEDED')
           and d.lifecycle in ('ACTIVE','DISPUTED','SUPERSEDED')
           and d.refresh_status not in ('STALE_BLOCKED','INVALID')
           and (not $5::boolean or not exists (
             select 1 from documents_kept_here k where k.document_id=d.id))
      ) expected,
      (
        select count(*)::int
          from unit_embeddings e
          join embedding_generations g on g.id=e.generation_id
          join knowledge_units u
            on u.id=e.unit_id and u.content_hash=e.content_hash

          join knowledge_documents d on d.id=u.document_id
         where e.generation_id=$1 and u.space_id=$2 and u.vault_id=$3
           and u.corpus_revision=$4
           and e.embedding_dimensions=g.dimensions
           and e.input_hash=akp_embedding_unit_input_hash(g.input_strategy,u.id,d.title,u.heading_path,u.body,u.locator)
           and u.embedding_eligible=true
           and u.lifecycle in ('ACTIVE','DISPUTED','SUPERSEDED')
           and d.lifecycle in ('ACTIVE','DISPUTED','SUPERSEDED')
           and d.refresh_status not in ('STALE_BLOCKED','INVALID')
           and (not $5::boolean or not exists (
             select 1 from documents_kept_here k where k.document_id=d.id))
      ) matching,
      (
        select count(*)::int from unit_embeddings where generation_id=$1
      ) stored
    `,
    [
      generationId,
      options.spaceId,
      options.vaultId,
      options.corpusRevision,
      madeByService(options.provider.descriptor),
    ],
  );
  return result.rows[0] ?? { expected: 0, matching: -1, stored: -1 };
}

async function deleteInvalidGenerationEmbeddings(
  db: Postgres,
  generationId: string,
  options: BuildEmbeddingIndexOptions,
): Promise<void> {
  await db.pool.query(
    `
    delete from unit_embeddings e
     where e.generation_id=$1
       and not exists (
         select 1
           from embedding_generations g
           join knowledge_units u
             on u.id=e.unit_id and u.content_hash=e.content_hash

           join knowledge_documents d on d.id=u.document_id
          where g.id=e.generation_id
            and u.space_id=$2 and u.vault_id=$3 and u.corpus_revision=$4
            and e.embedding_dimensions=g.dimensions
            and e.input_hash=akp_embedding_unit_input_hash(g.input_strategy,u.id,d.title,u.heading_path,u.body,u.locator)
            and u.embedding_eligible=true
            and u.lifecycle in ('ACTIVE','DISPUTED','SUPERSEDED')
            and d.lifecycle in ('ACTIVE','DISPUTED','SUPERSEDED')
            and d.refresh_status not in ('STALE_BLOCKED','INVALID')
            and (not $5::boolean or not exists (
              select 1 from documents_kept_here k where k.document_id=d.id))
       )
    `,
    [
      generationId,
      options.spaceId,
      options.vaultId,
      options.corpusRevision,
      madeByService(options.provider.descriptor),
    ],
  );
}

/**
 * Couple generation activation to the revision marker that made the build
 * current. A slower build for R1 must never retire R2 after the structural
 * marker has already advanced to R2.
 */
async function activateCurrentGeneration(
  db: Postgres,
  manager: EmbeddingGenerationManager,
  generationId: string,
  options: BuildEmbeddingIndexOptions,
): Promise<EmbeddingGeneration | null> {
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const marker = await client.query<{ corpus_revision: string }>(
      `select corpus_revision
         from vault_index_revisions
        where space_id=$1 and vault_id=$2
        for update`,
      [options.spaceId, options.vaultId],
    );
    if (marker.rows[0]?.corpus_revision !== options.corpusRevision) {
      await client.query("rollback");
      return null;
    }
    await client.query(`select * from akp_activate_embedding_generation($1)`, [
      generationId,
    ]);
    const updated = await client.query(
      `
      update vault_index_revisions
         set vector_revision=$3,
             status=case
               when lexical_revision=$3 and graph_revision=$3
                 and context_pack_revision=$3 then 'CONSISTENT'
               else 'DEGRADED'
             end,
             warnings=(
               select coalesce(jsonb_agg(value),'[]'::jsonb)
                 from jsonb_array_elements_text(warnings) value
                where value not in (
                  'VECTOR_BUILD_PENDING','VECTOR_BUILD_FAILED',
                  'VECTOR_DISABLED','VECTOR_DISABLED_PENDING_BENCHMARK',
                  'VECTOR_PROVIDER_UNAVAILABLE',
                  'VECTOR_PROVIDER_NOT_CONFIGURED',
                  'VECTOR_PROVIDER_CONFIGURATION_INVALID'
                )
             ),
             updated_at=now()
       where space_id=$1 and vault_id=$2 and corpus_revision=$3
      `,
      [options.spaceId, options.vaultId, options.corpusRevision],
    );
    if (updated.rowCount !== 1) {
      throw new Error("INDEX_REVISION_MARKER_NOT_CURRENT");
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  // The key of the service that made the previous index has no use now.
  await forgetUnusedVaultServices(db.pool, options.vaultId).catch(
    () => undefined,
  );
  const generation = await manager.get(generationId, {
    spaceId: options.spaceId,
    vaultId: options.vaultId,
    corpusRevision: options.corpusRevision,
  });
  if (!generation) throw new Error("EMBEDDING_GENERATION_NOT_FOUND");
  return generation;
}

/**
 * Copies the vectors that the source of a document already has. Its passages
 * are embedded when it is read, so that it can be found before anybody
 * approves it, and what is approved is mostly the same text: the same model
 * would only say the same of it again.
 */
async function reuseSourceEmbeddings(
  db: Postgres,
  units: readonly PreparedEmbeddingUnit[],
  generationId: string,
  descriptor: EmbeddingGenerationDescriptor,
  spaceId: string,
): Promise<string[]> {
  if (
    !units.length ||
    embeddingPassageContext(descriptor.inputStrategy) !== "body-v1" ||
    configurationHashForDescriptor(descriptor) !==
      configurationHashForDescriptor(LOCAL_MULTILINGUAL_E5_SMALL_DESCRIPTOR)
  )
    return [];
  const bodies = units.map((unit) =>
    createHash("sha256").update(unit.body, "utf8").digest("hex"),
  );
  const copied = await db.pool.query<{ unit_id: string }>(
    `
    insert into unit_embeddings(
      unit_id,generation_id,content_hash,embedding,embedding_dimensions,
      input_hash
    )
    select n.unit_id,$1,n.content_hash,c.embedding,$2,n.input_hash
      from unnest($3::uuid[],$4::text[],$5::text[],$6::text[])
             n(unit_id,content_hash,input_hash,body_sha256)
      join (
        select distinct on (e.body_sha256) e.body_sha256,e.embedding
          from source_projection_embeddings e
          join source_artifacts a on a.id=e.source_artifact_id
          join sources s on s.id=a.source_id
         where s.space_id=$7 and e.profile_sha256=$8
           and e.body_sha256=any($6::text[])
         order by e.body_sha256,a.created_at desc
      ) c on c.body_sha256=n.body_sha256
    on conflict(unit_id,generation_id) do nothing
    returning unit_id
    `,
    [
      generationId,
      descriptor.dimensions,
      units.map((unit) => unit.id),
      units.map((unit) => unit.content_hash),
      units.map((unit) => unit.input_hash),
      bodies,
      spaceId,
      SOURCE_E5_PROFILE_SHA256,
    ],
  );
  return copied.rows.map((row) => String(row.unit_id));
}

/**
 * Build one complete, provider-homogeneous vector generation for the current
 * vault snapshot. Existing active vectors remain selected until the new
 * generation is READY and the optional activation statement succeeds.
 */
export async function buildEmbeddingIndex(
  db: Postgres,
  options: BuildEmbeddingIndexOptions,
): Promise<BuildEmbeddingIndexResult> {
  if (!options.spaceId.trim()) throw new Error("SPACE_SCOPE_REQUIRED");
  if (!options.vaultId.trim()) throw new Error("VAULT_SCOPE_REQUIRED");
  if (!options.corpusRevision.trim())
    throw new Error("CORPUS_REVISION_REQUIRED");
  const batchSize = validBatchSize(options.batchSize);
  const descriptor = descriptorForProvider(options.provider);
  const configurationHash = configurationHashForDescriptor(descriptor);
  const manager = new EmbeddingGenerationManager(db);
  const toService = madeByService(descriptor);

  const rawUnits = await db.pool.query<EmbeddableUnitRow>(
    `
    select u.id,u.document_id,u.content_hash,u.body,u.heading_path,d.title,u.locator,
           case when $4 then akp_embedding_document_lead(u.id) else '' end document_lead
      from knowledge_units u
      join knowledge_documents d on d.id=u.document_id
     where u.space_id=$1 and u.vault_id=$2 and u.corpus_revision=$3
       and u.embedding_eligible=true
       and u.lifecycle in ('ACTIVE','DISPUTED','SUPERSEDED')
       and d.lifecycle in ('ACTIVE','DISPUTED','SUPERSEDED')
       and d.refresh_status not in ('STALE_BLOCKED','INVALID')
       and (not $5::boolean or not exists (
         select 1 from documents_kept_here k where k.document_id=d.id))
     order by u.document_id,u.structural_order,u.id
    `,
    [
      options.spaceId,
      options.vaultId,
      options.corpusRevision,
      embeddingPassageContext(descriptor.inputStrategy) ===
        "document-context-v1",
      toService,
    ],
  );

  const units = {
    rows: rawUnits.rows.map((unit): PreparedEmbeddingUnit => {
      const input = {
        body: unit.body,
        title: unit.title,
        headingPath: unit.heading_path,
        locator: unit.locator,
        documentLead: unit.document_lead,
      };
      return {
        ...unit,
        input_hash: embeddingPassageInputHash(input, descriptor.inputStrategy),
        input_text: embeddingPassageText(input, descriptor.inputStrategy),
      };
    }),
  };

  let generation = await manager.request({
    spaceId: options.spaceId,
    vaultId: options.vaultId,
    corpusRevision: options.corpusRevision,
    descriptor,
  });
  const coverage = await generationCoverage(
    db,
    generation.generationId,
    options,
  );
  const generationIsComplete =
    coverage.expected === units.rows.length &&
    coverage.matching === coverage.expected &&
    coverage.stored === coverage.expected;
  if (generation.status === "ACTIVE" && generationIsComplete) {
    // A repair can reset the revision marker while retaining this complete
    // generation. Restore query visibility on an idempotent activation.
    const activated = options.activate
      ? await activateCurrentGeneration(
          db,
          manager,
          generation.generationId,
          options,
        )
      : null;
    if (activated) generation = activated;
    return {
      generation,
      unitCount: units.rows.length,
      embeddingsReused: units.rows.length,
      embeddingsCreated: 0,
      activated: activated?.status === "ACTIVE",
      finished: true,
    };
  }
  if (
    (generation.status === "READY" || generation.status === "RETIRED") &&
    generationIsComplete
  ) {
    if (options.activate) {
      const activated = await activateCurrentGeneration(
        db,
        manager,
        generation.generationId,
        options,
      );
      if (activated) generation = activated;
    }
    return {
      generation,
      unitCount: units.rows.length,
      embeddingsReused: units.rows.length,
      embeddingsCreated: 0,
      activated: generation.status === "ACTIVE",
      finished: true,
    };
  }

  if (
    !generationIsComplete &&
    (generation.status === "ACTIVE" || generation.status === "READY")
  ) {
    generation = await manager.stale(generation.generationId, {
      spaceId: options.spaceId,
      vaultId: options.vaultId,
      corpusRevision: options.corpusRevision,
    });
  }

  generation = await manager.beginBuild(generation.generationId, {
    spaceId: options.spaceId,
    vaultId: options.vaultId,
    corpusRevision: options.corpusRevision,
  });
  await deleteInvalidGenerationEmbeddings(db, generation.generationId, options);
  let embeddingsReused = 0;
  let embeddingsCreated = 0;
  try {
    const alreadyWritten = await db.pool.query<{ unit_id: string }>(
      `
      select e.unit_id
        from unit_embeddings e
        join knowledge_units u
          on u.id=e.unit_id and u.content_hash=e.content_hash
        join knowledge_documents d on d.id=u.document_id
        join embedding_generations g on g.id=e.generation_id
       where e.generation_id=$1
         and u.space_id=$2 and u.vault_id=$3 and u.corpus_revision=$4
         and e.input_hash=akp_embedding_unit_input_hash(g.input_strategy,u.id,d.title,u.heading_path,u.body,u.locator)
      `,
      [
        generation.generationId,
        options.spaceId,
        options.vaultId,
        options.corpusRevision,
      ],
    );
    const completedUnitIds = new Set(
      alreadyWritten.rows.map((row) => String(row.unit_id)),
    );
    embeddingsReused += completedUnitIds.size;

    const missingUnits = units.rows.filter(
      (unit) => !completedUnitIds.has(unit.id),
    );
    // One statement copies what an earlier generation of the same model and
    // settings already computed for the same input: a publication changes a
    // few units, and the rest of a large vault must not cost a round trip each.
    const reused = missingUnits.length
      ? await db.pool.query<{ unit_id: string }>(
          `
          insert into unit_embeddings(
            unit_id,generation_id,content_hash,embedding,embedding_dimensions,
            input_hash
          )
          select n.unit_id,$13,n.content_hash,c.embedding,$6,n.input_hash
            from unnest($12::uuid[],$14::text[],$15::text[])
                   n(unit_id,content_hash,input_hash)
            join (
              select distinct on (e.input_hash) e.input_hash,e.embedding
                from unit_embeddings e
                join embedding_generations g on g.id=e.generation_id
               where g.space_id=$1 and g.vault_id=$2
                 and g.provider=$3 and g.model=$4 and g.model_revision=$5
                 and g.dimensions=$6 and g.normalization=$7
                 and g.input_strategy=$8 and g.configuration_version=$9
                 and g.runtime=$10 and g.configuration_hash=$11
                 and e.embedding_dimensions=$6
                 and e.input_hash=any($15::text[])
                 and g.id<>$13
               order by e.input_hash,g.created_at desc
            ) c on c.input_hash=n.input_hash
          on conflict(unit_id,generation_id) do nothing
          returning unit_id
          `,
          [
            options.spaceId,
            options.vaultId,
            descriptor.provider,
            descriptor.model,
            descriptor.modelRevision,
            descriptor.dimensions,
            descriptor.normalization,
            descriptor.inputStrategy,
            descriptor.configurationVersion,
            serializeEmbeddingRuntime(descriptor.runtime),
            configurationHash,
            missingUnits.map((unit) => unit.id),
            generation.generationId,
            missingUnits.map((unit) => unit.content_hash),
            missingUnits.map((unit) => unit.input_hash),
          ],
        )
      : { rows: [] };
    const reusedUnitIds = new Set(
      reused.rows.map((row) => String(row.unit_id)),
    );
    for (const unitId of await reuseSourceEmbeddings(
      db,
      missingUnits.filter((unit) => !reusedUnitIds.has(unit.id)),
      generation.generationId,
      descriptor,
      options.spaceId,
    ))
      reusedUnitIds.add(unitId);
    embeddingsReused += reusedUnitIds.size;
    // A batch takes as long as its longest text: those of a size go together.
    const needsInference = missingUnits
      .filter((unit) => !reusedUnitIds.has(unit.id))
      .sort((left, right) => left.input_text.length - right.input_text.length);
    const stopAt =
      options.sliceMs === undefined ? Infinity : Date.now() + options.sliceMs;
    for (let start = 0; start < needsInference.length; start += batchSize) {
      // Always one batch, so that even the shortest slice moves forward.
      if (start > 0 && Date.now() >= stopAt)
        return {
          generation,
          unitCount: units.rows.length,
          embeddingsReused,
          embeddingsCreated,
          activated: false,
          finished: false,
        };
      const batch = needsInference.slice(start, start + batchSize);
      // A source may have been closed to services since this began.
      if (toService) {
        const documents = batch.map((unit) => unit.document_id);
        const mayLeave = await documentsThatMayLeave(db, documents);
        if (documents.some((id) => !mayLeave.has(id)))
          throw new Error("EMBEDDING_SOURCE_POLICY_CHANGED");
      }
      const vectors = await options.provider.embed(
        batch.map((unit) => unit.input_text),
        "passage",
      );
      if (vectors.length !== batch.length) {
        throw new Error("EMBEDDING_PROVIDER_RESULT_COUNT_MISMATCH");
      }
      for (const [index, unit] of batch.entries()) {
        const vector = vectors[index];
        if (!vector) throw new Error("EMBEDDING_PROVIDER_RESULT_MISSING");
        await manager.writeEmbedding({
          generationId: generation.generationId,
          unitId: unit.id,
          contentHash: unit.content_hash,
          inputHash: unit.input_hash,
          embedding: vector,
        });
        embeddingsCreated += 1;
      }
    }
    generation = await manager.markReady(
      generation.generationId,
      units.rows.length,
      {
        spaceId: options.spaceId,
        vaultId: options.vaultId,
        corpusRevision: options.corpusRevision,
      },
    );
    if (options.activate) {
      const activated = await activateCurrentGeneration(
        db,
        manager,
        generation.generationId,
        options,
      );
      if (activated) generation = activated;
    }
    return {
      generation,
      unitCount: units.rows.length,
      embeddingsReused,
      embeddingsCreated,
      activated: generation.status === "ACTIVE",
      finished: true,
    };
  } catch (error) {
    await manager
      .fail(generation.generationId, "EMBEDDING_BUILD_FAILED", {
        spaceId: options.spaceId,
        vaultId: options.vaultId,
        corpusRevision: options.corpusRevision,
      })
      .catch(() => undefined);
    throw error;
  }
}
