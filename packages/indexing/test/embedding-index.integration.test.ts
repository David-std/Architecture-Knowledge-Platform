import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Postgres } from "@akp/postgres";
import {
  embeddingPassageInputHash,
  embeddingPassageText,
  LOCAL_MULTILINGUAL_E5_SMALL_DESCRIPTOR,
  SOURCE_E5_PROFILE_SHA256,
  withEmbeddingPassageContext,
} from "@akp/retrieval";
import type {
  EmbeddingDescriptor,
  EmbeddingInputRole,
  EmbeddingProvider,
  EmbeddingRequestOptions,
} from "@akp/retrieval";
import { buildEmbeddingIndex } from "../src/embedding-index.js";
import { resumeVectorBuild } from "../src/vector-build.js";
import {
  EmbeddingGenerationManager,
  configurationHashForDescriptor,
} from "../src/embedding-generation.js";

const databaseUrl = process.env.DATABASE_URL;

interface Fixture {
  db: Postgres;
  organizationId: string;
  spaceId: string;
  vaultId: string;
  documentId: string;
  unitIds: string[];
  unitHashes: string[];
}

interface StubProvider extends EmbeddingProvider {
  readonly calls: number;
  readonly roles: EmbeddingInputRole[];
  readonly inputs: string[][];
  readonly started: Promise<void>;
  release(): void;
}

interface StubProviderOptions {
  descriptor: EmbeddingDescriptor;
  outputDimensions?: number;
  failure?: Error;
  blockUntilReleased?: boolean;
}

function vector(dimensions: number, value: number): number[] {
  const values = Array.from({ length: dimensions }, (_, index) =>
    index === 0 ? value : value / (index + 1),
  );
  const norm = Math.hypot(...values);
  return values.map((component) => component / norm);
}

/**
 * A deliberately small provider double. It records the role supplied by the
 * indexer and can pause/fail inference so the database lifecycle is observable
 * while a new generation is still BUILDING.
 */
function stubProvider(options: StubProviderOptions): StubProvider {
  let callCount = 0;
  const roles: EmbeddingInputRole[] = [];
  const inputs: string[][] = [];
  let resolveStarted: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    resolveStarted = resolve;
  });
  let resolveRelease: () => void = () => undefined;
  const releaseSignal = new Promise<void>((resolve) => {
    resolveRelease = resolve;
  });

  return {
    descriptor: options.descriptor,
    get calls() {
      return callCount;
    },
    roles,
    inputs,
    started,
    release: resolveRelease,
    async embed(
      texts: readonly string[],
      request?: EmbeddingInputRole | EmbeddingRequestOptions,
    ): Promise<number[][]> {
      callCount += 1;
      inputs.push([...texts]);
      const role =
        typeof request === "string" ? request : (request?.role ?? "passage");
      roles.push(role);
      resolveStarted();
      if (options.blockUntilReleased) await releaseSignal;
      if (options.failure) throw options.failure;
      const outputDimensions =
        options.outputDimensions ?? options.descriptor.dimensions;
      return texts.map((_, index) =>
        vector(outputDimensions, (index + 1) / 10),
      );
    },
  };
}

function descriptor(
  overrides: Partial<EmbeddingDescriptor> = {},
): EmbeddingDescriptor {
  return {
    provider: "integration-test-provider",
    model: "integration-test-model",
    modelRevision: "integration-test-revision-1",
    dimensions: 4,
    normalization: "l2",
    inputStrategy: "passage-prefix-v1",
    configurationVersion: "integration-test-config-v1",
    runtime: { backend: "integration-test", device: "cpu" },
    ...overrides,
  };
}

async function createFixture(databaseUrlValue: string): Promise<Fixture> {
  const db = new Postgres(databaseUrlValue);
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const vaultId = randomUUID();
  const documentId = randomUUID();
  const unitIds = [randomUUID(), randomUUID()];
  const unitHashes = ["a".repeat(64), "b".repeat(64)];
  const corpusRevision = "embedding-index-revision-1";

  await db.pool.query(
    `insert into organizations(id,slug,name) values($1,$2,$3)`,
    [
      organizationId,
      `ei-${organizationId.slice(0, 8)}`,
      "Embedding index test",
    ],
  );
  await db.pool.query(
    `insert into spaces(
       id,organization_id,slug,name,visibility,knowledge_repo_path
     ) values($1,$2,$3,$4,'PRIVATE',$5)`,
    [
      spaceId,
      organizationId,
      `ei-${spaceId.slice(0, 8)}`,
      "Embedding index test space",
      "C:/akp/embedding-index-test",
    ],
  );
  await db.pool.query(
    `insert into vaults(
       id,space_id,canonical_path,name,read_only,current_revision,
       vault_key,local_path,visibility,enabled
     ) values($1,$2,$3,$4,true,$5,$6,$3,'PRIVATE',true)`,
    [
      vaultId,
      spaceId,
      "C:/akp/embedding-index-test",
      "Embedding index test vault",
      corpusRevision,
      `ei-${vaultId.slice(0, 8)}`,
    ],
  );
  await db.pool.query(
    `insert into knowledge_documents(
       id,space_id,vault_id,path,external_id,title,type,lifecycle,
       trust_tier,current_revision,body_cache,frontmatter,aliases,layer,
       content_hash,token_estimate,raw_links
     ) values($1,$2,$3,'managed/embedding-index.md','EI-DOC',
       'Embedding index fixture','note','ACTIVE','CURATED',$4,$5,$6,'{}',
       'test',$7,8,'[]'::jsonb)`,
    [
      documentId,
      spaceId,
      vaultId,
      corpusRevision,
      "Two units used to verify generation construction and cache reuse.",
      JSON.stringify({ id: "EI-DOC", type: "note" }),
      "c".repeat(64),
    ],
  );
  for (const [index, unitId] of unitIds.entries()) {
    await db.pool.query(
      `insert into knowledge_units(
         id,document_id,space_id,vault_id,unit_key,unit_type,heading_path,
         body,content_hash,corpus_revision,lifecycle,trust_tier,source_ids,
         token_estimate,document_revision,permissions,locator,structural_order,
         container_only,embedding_eligible
       ) values($1,$2,$3,$4,$5,'PARAGRAPH','{}',$6,$7,$8,'ACTIVE','CURATED',
         '{}',4,$8,'{}'::jsonb,'{}'::jsonb,$9,false,true)`,
      [
        unitId,
        documentId,
        spaceId,
        vaultId,
        `paragraph-${index + 1}`,
        index === 0
          ? "A unit about publishing content."
          : "A unit about enrolment rules.",
        unitHashes[index],
        corpusRevision,
        index,
      ],
    );
  }

  return {
    db,
    organizationId,
    spaceId,
    vaultId,
    documentId,
    unitIds,
    unitHashes,
  };
}

async function prepareRevision(
  fixture: Fixture,
  corpusRevision: string,
): Promise<void> {
  await fixture.db.pool.query(
    `update vaults set current_revision=$1 where id=$2`,
    [corpusRevision, fixture.vaultId],
  );
  await fixture.db.pool.query(
    `update knowledge_documents set current_revision=$1 where id=$2`,
    [corpusRevision, fixture.documentId],
  );
  // Structural indexing owns revisioned unit snapshots. Clone the stable test
  // content into the requested revision instead of mutating the prior rows,
  // because ACTIVE generations must retain their FK targets during a rebuild.
  await fixture.db.pool.query(
    `insert into knowledge_units(
       document_id,space_id,vault_id,unit_key,unit_type,heading_path,body,
       content_hash,corpus_revision,lifecycle,trust_tier,source_ids,
       token_estimate,document_revision,permissions,locator,structural_order,
       container_only,embedding_eligible
     )
     select document_id,space_id,vault_id,unit_key,unit_type,heading_path,body,
            content_hash,$1,lifecycle,trust_tier,source_ids,token_estimate,$1,
            permissions,locator,structural_order,container_only,embedding_eligible
       from knowledge_units
      where document_id=$2 and corpus_revision='embedding-index-revision-1'
     on conflict(document_id,unit_key,corpus_revision) do nothing`,
    [corpusRevision, fixture.documentId],
  );
  await fixture.db.pool.query(
    `insert into vault_index_revisions(
       space_id,vault_id,corpus_revision,lexical_revision,graph_revision,
       context_pack_revision,status,warnings
     ) values($1,$2,$3,$3,$3,$3,'DEGRADED','[]'::jsonb)
     on conflict(space_id,vault_id) do update set
       corpus_revision=excluded.corpus_revision,
       lexical_revision=excluded.lexical_revision,
       vector_revision=null,
       graph_revision=excluded.graph_revision,
       context_pack_revision=excluded.context_pack_revision,
       status=excluded.status,
       warnings=excluded.warnings,
       updated_at=now()`,
    [fixture.spaceId, fixture.vaultId, corpusRevision],
  );
}

async function cleanupFixture(fixture: Fixture): Promise<void> {
  await fixture.db.pool.query(
    `delete from vault_index_revisions where vault_id=$1`,
    [fixture.vaultId],
  );
  await fixture.db.pool.query(
    `delete from embedding_generations where vault_id=$1`,
    [fixture.vaultId],
  );
  await fixture.db.pool.query(`delete from knowledge_documents where id=$1`, [
    fixture.documentId,
  ]);
  await fixture.db.pool.query(`delete from vaults where id=$1`, [
    fixture.vaultId,
  ]);
  await fixture.db.pool.query(`delete from spaces where id=$1`, [
    fixture.spaceId,
  ]);
  await fixture.db.pool.query(`delete from organizations where id=$1`, [
    fixture.organizationId,
  ]);
  await fixture.db.pool.end();
}

/** A source whose only passage already has its vector. */
async function readSource(
  fixture: Fixture,
  passage: string,
  embedding: readonly number[],
): Promise<void> {
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  const [sourceId, artifactId, hash] = [
    randomUUID(),
    randomUUID(),
    sha(randomUUID()),
  ];
  const { pool } = fixture.db;
  await pool.query(
    `insert into sources(id,space_id,source_uri,sha256,byte_size,object_key)
     values($1,$2,'file:///g.md',$3,10,'o')`,
    [sourceId, fixture.spaceId, hash],
  );
  await pool.query(
    `insert into source_artifacts(
       id,source_id,kind,object_key,source_hash,extractor,extractor_version,
       quality,artifact_schema_version,configuration_hash,
       structured_content_hash,document_artifact,source_markdown,
       source_markdown_hash,source_markdown_renderer_version)
     values($1,$2,'document-artifact','k',$3,'e','1','HIGH','1.0',$3,$3,$4,$5,
            $6,'1.0')`,
    [
      artifactId,
      sourceId,
      hash,
      JSON.stringify({
        source_id: sourceId,
        source_hash: hash,
        configuration: {},
        media_type: "text/markdown",
        extractor: "e",
        extractor_version: "1",
      }),
      passage,
      sha(passage),
    ],
  );
  await pool.query(
    `insert into source_projection_units(
       source_artifact_id,source_id,source_sha256,markdown_sha256,unit_key,
       unit_type,heading_path,body,body_sha256,source_span_sha256,locator,
       structural_order)
     values($1,$2,$3,$5,'u1','SECTION','{}',$4,$5,$3,'{}',0)`,
    [artifactId, sourceId, hash, passage, sha(passage)],
  );
  await pool.query(
    `insert into source_projection_embeddings(
       source_artifact_id,unit_key,body_sha256,profile_sha256,embedding)
     values($1,'u1',$2,$3,$4::vector)`,
    [
      artifactId,
      sha(passage),
      SOURCE_E5_PROFILE_SHA256,
      JSON.stringify(embedding),
    ],
  );
}

describe("buildEmbeddingIndex PostgreSQL integration", () => {
  it.skipIf(!databaseUrl)(
    "does not compute again the vector that the source of a passage has",
    async () => {
      const fixture = await createFixture(databaseUrl!);
      try {
        const known = vector(384, 0.7);
        await readSource(fixture, "A unit about publishing content.", known);
        const build = (provider: StubProvider) =>
          buildEmbeddingIndex(fixture.db, {
            spaceId: fixture.spaceId,
            vaultId: fixture.vaultId,
            corpusRevision: "embedding-index-revision-1",
            provider,
          });
        // Another model has everything to say.
        const other = stubProvider({ descriptor: descriptor() });
        expect(await build(other)).toMatchObject({ embeddingsCreated: 2 });

        const same = stubProvider({
          descriptor: LOCAL_MULTILINGUAL_E5_SMALL_DESCRIPTOR,
        });
        const built = await build(same);
        expect(built).toMatchObject({
          embeddingsReused: 1,
          embeddingsCreated: 1,
          finished: true,
        });
        expect(same.inputs).toEqual([["A unit about enrolment rules."]]);
        const stored = await fixture.db.pool.query<{ distance: number }>(
          `select embedding <=> $3::vector distance from unit_embeddings
            where generation_id=$1 and unit_id=$2`,
          [
            built.generation.generationId,
            fixture.unitIds[0],
            JSON.stringify(known),
          ],
        );
        expect(stored.rows[0]!.distance).toBeCloseTo(0, 5);
      } finally {
        await fixture.db.pool.query(
          `delete from source_artifacts a using sources s
            where s.id=a.source_id and s.space_id=$1`,
          [fixture.spaceId],
        );
        await fixture.db.pool.query("delete from sources where space_id=$1", [
          fixture.spaceId,
        ]);
        await cleanupFixture(fixture);
      }
    },
  );

  it.skipIf(!databaseUrl)(
    "computes the vectors of a large vault in slices and then drops the previous copy",
    async () => {
      const fixture = await createFixture(databaseUrl!);
      try {
        const { pool } = fixture.db;
        await prepareRevision(fixture, "embedding-index-revision-1");
        await buildEmbeddingIndex(fixture.db, {
          spaceId: fixture.spaceId,
          vaultId: fixture.vaultId,
          corpusRevision: "embedding-index-revision-1",
          provider: stubProvider({ descriptor: descriptor() }),
          activate: true,
        });
        await prepareRevision(fixture, "embedding-index-revision-2");
        await pool.query(
          `insert into knowledge_units(document_id,space_id,vault_id,unit_key,unit_type,body,content_hash,corpus_revision,lifecycle,trust_tier,embedding_eligible,document_revision,structural_order,permissions,locator)
           select document_id,space_id,vault_id,'more-'||n,'PARAGRAPH',body||n,encode(sha256(n::text::bytea),'hex'),corpus_revision,lifecycle,trust_tier,true,document_revision,structural_order,permissions,locator
             from knowledge_units cross join generate_series(1,150) n
            where vault_id=$1 and corpus_revision=$2 and unit_key='paragraph-1'`,
          [fixture.vaultId, "embedding-index-revision-2"],
        );
        await pool.query(
          `update vault_index_revisions set warnings='["VECTOR_BUILD_PENDING"]',vector_revision=$2 where vault_id=$1`,
          [fixture.vaultId, "embedding-index-revision-1"],
        );
        const state = async () =>
          (
            await pool.query(
              `select i.vector_revision,i.warnings,
                      (select count(*)::int from knowledge_units u where u.vault_id=i.vault_id and u.corpus_revision<>i.corpus_revision) old,
                      (select g.corpus_revision from embedding_generations g where g.vault_id=i.vault_id and g.status='ACTIVE') active
                 from vault_index_revisions i where i.vault_id=$1`,
              [fixture.vaultId],
            )
          ).rows[0];
        const provider = stubProvider({ descriptor: descriptor() });
        const slice = () =>
          resumeVectorBuild(fixture.db, {
            sliceMs: 0,
            provider: async () => provider,
          });

        // The vectors in use answer until the new ones are complete.
        expect(await slice()).toMatchObject({
          vaultId: fixture.vaultId,
          finished: false,
        });
        expect(await state()).toEqual({
          vector_revision: "embedding-index-revision-1",
          warnings: ["VECTOR_BUILD_PENDING"],
          old: 2,
          active: "embedding-index-revision-1",
        });
        expect((await slice())?.finished).toBe(false);
        expect((await slice())?.finished).toBe(true);
        expect(await state()).toEqual({
          vector_revision: "embedding-index-revision-2",
          warnings: [],
          old: 0,
          active: "embedding-index-revision-2",
        });
        // Nothing was computed twice.
        expect(provider.inputs.flat()).toHaveLength(150);
        expect(await slice()).toBeNull();
      } finally {
        await cleanupFixture(fixture);
      }
    },
  );

  it.skipIf(!databaseUrl)(
    "fills legacy input fingerprints for a bulk vector statement without recursion",
    async () => {
      const fixture = await createFixture(databaseUrl!);
      try {
        const revision = "embedding-index-revision-1";
        await prepareRevision(fixture, revision);
        await fixture.db.pool.query(
          `insert into knowledge_units(document_id,space_id,vault_id,unit_key,unit_type,body,content_hash,corpus_revision,lifecycle,trust_tier,embedding_eligible,document_revision,structural_order,permissions,locator)
        select document_id,space_id,vault_id,'bulk-'||n,'PARAGRAPH',body,content_hash,corpus_revision,lifecycle,trust_tier,true,document_revision,structural_order,permissions,locator from knowledge_units cross join generate_series(1,1024) n where id=$1`,
          [fixture.unitIds[0]],
        );
        const manager = new EmbeddingGenerationManager(fixture.db);
        const generation = await manager.request({
          spaceId: fixture.spaceId,
          vaultId: fixture.vaultId,
          corpusRevision: revision,
          descriptor: descriptor(),
        });
        await manager.beginBuild(generation.generationId);
        await fixture.db.pool.query(
          "insert into unit_embeddings(unit_id,generation_id,content_hash,embedding,embedding_dimensions) select id,$1,content_hash,$2::vector,4 from knowledge_units where vault_id=$3 and corpus_revision=$4",
          [
            generation.generationId,
            JSON.stringify(vector(4, 0.2)),
            fixture.vaultId,
            revision,
          ],
        );
        const count = await fixture.db.pool.query(
          "select count(*)::int count,count(*) filter(where e.input_hash=akp_embedding_passage_input_hash(g.input_strategy,d.title,u.heading_path,u.body))::int matching from unit_embeddings e join embedding_generations g on g.id=e.generation_id join knowledge_units u on u.id=e.unit_id join knowledge_documents d on d.id=u.document_id where e.generation_id=$1",
          [generation.generationId],
        );
        expect(count.rows[0]).toEqual({ count: 1026, matching: 1026 });
        expect(
          (await manager.ready(generation.generationId, 1026)).status,
        ).toBe("READY");
      } finally {
        await cleanupFixture(fixture);
      }
    },
    30_000,
  );

  it.skipIf(!databaseUrl)(
    "builds document-context inputs that the database recomputes exactly",
    async () => {
      const fixture = await createFixture(databaseUrl!);
      const base = stubProvider({ descriptor: descriptor() });
      const contextual = withEmbeddingPassageContext(
        base,
        "document-context-v1",
      );
      const strategy = contextual.descriptor.inputStrategy;
      const revision1 = "embedding-index-revision-1";
      const options = {
        spaceId: fixture.spaceId,
        vaultId: fixture.vaultId,
        corpusRevision: revision1,
        provider: contextual,
      };
      const leadBody =
        "Supply agreement between\tNorthwind  Clinic\r\nand Example Supplies é\u{1F680}.";
      try {
        await prepareRevision(fixture, revision1);
        await fixture.db.pool.query(
          "update knowledge_units set body=$1 where id=$2",
          [leadBody, fixture.unitIds[0]],
        );
        await fixture.db.pool.query(
          "update knowledge_units set heading_path=$1,locator=$2 where id=$3",
          [
            ["Embedding index fixture", "Machine extract"],
            JSON.stringify({ page: 7, sheet: "Rates", table: 2.0, row: "4" }),
            fixture.unitIds[1],
          ],
        );
        const first = await buildEmbeddingIndex(fixture.db, {
          ...options,
          activate: true,
        });
        expect(first.embeddingsCreated).toBe(2);
        expect(first.activated).toBe(true);
        expect(base.inputs.flat()).toEqual([
          `Document: Embedding index fixture\n\n${leadBody}`,
          [
            "Document: Embedding index fixture",
            "About: Supply agreement between Northwind Clinic and Example Supplies é\u{1F680}.",
            "Location: page 7, sheet Rates, table 2",
            "Section: Machine extract",
            "",
            "A unit about enrolment rules.",
          ].join("\n"),
        ]);
        const rows = await fixture.db.pool.query<{
          sql_text: string;
          body: string;
          title: string;
          heading_path: string[];
          locator: unknown;
          lead: string;
        }>(
          `select akp_embedding_unit_input_text($1,u.id,d.title,u.heading_path,u.body,u.locator) sql_text,u.body,d.title,
                  u.heading_path,u.locator,akp_embedding_document_lead(u.id) lead
             from knowledge_units u join knowledge_documents d on d.id=u.document_id
            where u.document_id=$2 and u.corpus_revision=$3`,
          [strategy, fixture.documentId, revision1],
        );
        expect(rows.rows).toHaveLength(2);
        for (const row of rows.rows)
          expect(row.sql_text).toBe(
            embeddingPassageText(
              {
                body: row.body,
                title: row.title,
                headingPath: row.heading_path,
                locator: row.locator,
                documentLead: row.lead,
              },
              strategy,
            ),
          );
        // Body-only and title-heading inputs of the same units are unchanged.
        const legacy = await fixture.db.pool.query<{ same: boolean }>(
          `select bool_and(
                    akp_embedding_unit_input_text('passage-prefix-v1',u.id,d.title,u.heading_path,u.body,u.locator)=u.body
                and akp_embedding_unit_input_text($2,u.id,d.title,u.heading_path,u.body,u.locator)=
                    akp_embedding_passage_input_text($2,d.title,u.heading_path,u.body)
                  ) same
             from knowledge_units u join knowledge_documents d on d.id=u.document_id
            where u.document_id=$1`,
          [fixture.documentId, "passage-prefix-v1+title-heading-v1"],
        );
        expect(legacy.rows[0]?.same).toBe(true);

        // Changing only the lead paragraph invalidates every passage quoting it.
        const revision2 = "embedding-index-revision-2";
        await prepareRevision(fixture, revision2);
        await fixture.db.pool.query(
          "update knowledge_units set body='Supply agreement with Other Supplies.' where document_id=$1 and corpus_revision=$2 and unit_key='paragraph-1'",
          [fixture.documentId, revision2],
        );
        const next = await buildEmbeddingIndex(fixture.db, {
          ...options,
          corpusRevision: revision2,
          activate: true,
        });
        expect(next.embeddingsCreated).toBe(2);
        expect(next.embeddingsReused).toBe(0);
        expect(base.inputs.flat().at(-1)).toContain(
          "About: Supply agreement with Other Supplies.",
        );
      } finally {
        await cleanupFixture(fixture);
      }
    },
    30_000,
  );

  it.skipIf(!databaseUrl)(
    "binds contextual generations and reuse to exact metadata/body inputs",
    async () => {
      const fixture = await createFixture(databaseUrl!);
      const base = stubProvider({ descriptor: descriptor() });
      const contextual = withEmbeddingPassageContext(base, "title-heading-v1");
      const revision1 = "embedding-index-revision-1";
      const options = {
        spaceId: fixture.spaceId,
        vaultId: fixture.vaultId,
        corpusRevision: revision1,
        provider: contextual,
      };
      try {
        await prepareRevision(fixture, revision1);
        const raw = await buildEmbeddingIndex(fixture.db, {
          ...options,
          provider: base,
          activate: true,
        });
        const first = await buildEmbeddingIndex(fixture.db, options);
        expect(first.generation.generationId).not.toBe(
          raw.generation.generationId,
        );
        expect(first.embeddingsCreated).toBe(2);
        expect(
          base.inputs[1]?.every((text) => text.startsWith("Document: ")),
        ).toBe(true);
        expect(
          (
            await new EmbeddingGenerationManager(fixture.db).getActive(
              fixture.spaceId,
              fixture.vaultId,
            )
          )?.generationId,
        ).toBe(raw.generation.generationId);
        expect(
          (await buildEmbeddingIndex(fixture.db, options)).embeddingsReused,
        ).toBe(2);
        const title = "🚀".repeat(170) + "Other title";
        await fixture.db.pool.query(
          "update knowledge_documents set title=$1 where id=$2",
          [title, fixture.documentId],
        );
        expect(
          (
            await fixture.db.pool.query(
              "select akp_embedding_generation_is_complete($1) complete",
              [first.generation.generationId],
            )
          ).rows[0]?.complete,
        ).toBe(false);
        const repaired = await buildEmbeddingIndex(fixture.db, {
          ...options,
          activate: true,
        });
        expect(repaired.embeddingsCreated).toBe(2);
        expect(repaired.embeddingsReused).toBe(0);
        expect(repaired.activated).toBe(true);
        const revision2 = "embedding-index-revision-2";
        await prepareRevision(fixture, revision2);
        const heading = "é".repeat(350);
        await fixture.db.pool.query(
          "update knowledge_units set heading_path=$1 where document_id=$2 and corpus_revision=$3 and unit_key='paragraph-1'",
          [["root", heading], fixture.documentId, revision2],
        );
        const next = await buildEmbeddingIndex(fixture.db, {
          ...options,
          corpusRevision: revision2,
        });
        expect(next.embeddingsCreated).toBe(1);
        expect(next.embeddingsReused).toBe(1);
        const stored = await fixture.db.pool.query<{
          content_hash: string;
          input_hash: string;
          body: string;
          title: string;
          heading_path: string[];
        }>(
          "select e.content_hash,e.input_hash,u.body,d.title,u.heading_path from unit_embeddings e join knowledge_units u on u.id=e.unit_id join knowledge_documents d on d.id=u.document_id where e.generation_id=$1",
          [next.generation.generationId],
        );
        for (const row of stored.rows) {
          expect(fixture.unitHashes).toContain(row.content_hash);
          expect(row.input_hash).toBe(
            embeddingPassageInputHash(
              {
                title: row.title,
                body: row.body,
                headingPath: row.heading_path,
              },
              contextual.descriptor.inputStrategy,
            ),
          );
        }
        // Direct SQL cannot claim contextual evidence without its input fingerprint.
        const manager = new EmbeddingGenerationManager(fixture.db);
        const guarded = await manager.request({
          ...options,
          descriptor: {
            ...contextual.descriptor,
            configurationVersion: "guarded-input-v1",
          },
        });
        await manager.beginBuild(guarded.generationId);
        await expect(
          fixture.db.pool.query(
            "insert into unit_embeddings(unit_id,generation_id,content_hash,embedding,embedding_dimensions) values($1,$2,$3,$4::vector,4)",
            [
              fixture.unitIds[0],
              guarded.generationId,
              fixture.unitHashes[0],
              JSON.stringify(vector(4, 0.2)),
            ],
          ),
        ).rejects.toThrow(/EMBEDDING_INPUT_HASH_MISMATCH/);
        await expect(
          manager.writeEmbedding({
            generationId: guarded.generationId,
            unitId: fixture.unitIds[0]!,
            contentHash: fixture.unitHashes[0]!,
            inputHash: "0".repeat(64),
            embedding: vector(4, 0.2),
          }),
        ).rejects.toThrow(/EMBEDDING_INPUT_HASH_MISMATCH/);
      } finally {
        await cleanupFixture(fixture);
      }
    },
    30_000,
  );

  it.skipIf(!databaseUrl)(
    "embeds a superseded edition so it stays reachable by meaning",
    async () => {
      if (!databaseUrl) return;
      const fixture = await createFixture(databaseUrl);
      const provider = stubProvider({ descriptor: descriptor() });
      const revision = "embedding-index-revision-1";
      try {
        await prepareRevision(fixture, revision);
        await fixture.db.pool.query(
          `update knowledge_documents set lifecycle='SUPERSEDED' where id=$1`,
          [fixture.documentId],
        );
        await fixture.db.pool.query(
          `update knowledge_units set lifecycle='SUPERSEDED' where document_id=$1`,
          [fixture.documentId],
        );
        const built = await buildEmbeddingIndex(fixture.db, {
          spaceId: fixture.spaceId,
          vaultId: fixture.vaultId,
          corpusRevision: revision,
          provider,
          activate: false,
        });
        expect(built.generation.status).toBe("READY");
        expect(built.unitCount).toBe(2);
        expect(built.embeddingsCreated).toBe(2);
      } finally {
        await cleanupFixture(fixture);
      }
    },
    30_000,
  );

  it.skipIf(!databaseUrl)(
    "builds a complete READY generation, keeps READY unactivated, and reuses content hashes",
    async () => {
      if (!databaseUrl) return;
      const fixture = await createFixture(databaseUrl);
      const provider = stubProvider({ descriptor: descriptor() });
      const revision1 = "embedding-index-revision-1";
      const revision2 = "embedding-index-revision-2";
      try {
        await prepareRevision(fixture, revision1);
        const first = await buildEmbeddingIndex(fixture.db, {
          spaceId: fixture.spaceId,
          vaultId: fixture.vaultId,
          corpusRevision: revision1,
          provider,
          activate: false,
        });

        expect(first.generation.status).toBe("READY");
        expect(first.activated).toBe(false);
        expect(first.unitCount).toBe(2);
        expect(first.embeddingsCreated).toBe(2);
        expect(first.embeddingsReused).toBe(0);
        expect(provider.calls).toBe(1);
        expect(provider.roles).toEqual(["passage"]);
        expect(
          (
            await fixture.db.pool.query(
              `select count(*)::int as count from embedding_generations
                where vault_id=$1 and status='ACTIVE'`,
              [fixture.vaultId],
            )
          ).rows[0]?.count,
        ).toBe(0);

        const persistedFirst = await fixture.db.pool.query<{
          dimensions: number;
          input_strategy: string;
          configuration_version: string;
          runtime: string;
          configuration_hash: string;
        }>(
          `select dimensions,input_strategy,configuration_version,runtime,
                  configuration_hash
             from embedding_generations where id=$1`,
          [first.generation.generationId],
        );
        expect(persistedFirst.rows[0]).toMatchObject({
          dimensions: 4,
          input_strategy: "passage-prefix-v1",
          configuration_version: "integration-test-config-v1",
          runtime: '{"backend":"integration-test","device":"cpu"}',
          configuration_hash: configurationHashForDescriptor(
            provider.descriptor,
          ),
        });

        const vectorsFirst = await fixture.db.pool.query<{
          count: number;
          dimensions: number;
        }>(
          `select count(*)::int as count,
                  min(embedding_dimensions)::int as dimensions
             from unit_embeddings where generation_id=$1`,
          [first.generation.generationId],
        );
        expect(vectorsFirst.rows[0]).toEqual({ count: 2, dimensions: 4 });

        // Calling the same revision is idempotent and does not infer again.
        const repeated = await buildEmbeddingIndex(fixture.db, {
          spaceId: fixture.spaceId,
          vaultId: fixture.vaultId,
          corpusRevision: revision1,
          provider,
          activate: false,
        });
        expect(repeated.generation.generationId).toBe(
          first.generation.generationId,
        );
        expect(repeated.generation.status).toBe("READY");
        expect(repeated.embeddingsReused).toBe(2);
        expect(repeated.embeddingsCreated).toBe(0);
        expect(provider.calls).toBe(1);

        // READY remains inactive until activation is explicitly requested.
        await prepareRevision(fixture, revision1);
        const activatedFirst = await buildEmbeddingIndex(fixture.db, {
          spaceId: fixture.spaceId,
          vaultId: fixture.vaultId,
          corpusRevision: revision1,
          provider,
          activate: true,
        });
        expect(activatedFirst.generation.status).toBe("ACTIVE");
        expect(activatedFirst.activated).toBe(true);

        // A new corpus revision creates a distinct generation, but identical
        // content_hash values are copied from the compatible prior generation.
        await prepareRevision(fixture, revision2);
        const reused = await buildEmbeddingIndex(fixture.db, {
          spaceId: fixture.spaceId,
          vaultId: fixture.vaultId,
          corpusRevision: revision2,
          provider,
          activate: false,
        });
        expect(reused.generation.generationId).not.toBe(
          first.generation.generationId,
        );
        expect(reused.generation.status).toBe("READY");
        expect(reused.embeddingsReused).toBe(2);
        expect(reused.embeddingsCreated).toBe(0);
        expect(provider.calls).toBe(1);
        expect(
          (
            await fixture.db.pool.query(
              `select count(*)::int as count from unit_embeddings
                where generation_id=$1`,
              [reused.generation.generationId],
            )
          ).rows[0]?.count,
        ).toBe(2);

        // A completed R2 build that finishes after the structural marker has
        // advanced to R3 must remain READY. It must not retire the still
        // selected R1 generation or advertise a stale vector revision.
        const revision3 = "embedding-index-revision-3";
        await prepareRevision(fixture, revision3);
        const superseded = await buildEmbeddingIndex(fixture.db, {
          spaceId: fixture.spaceId,
          vaultId: fixture.vaultId,
          corpusRevision: revision2,
          provider,
          activate: true,
        });
        expect(superseded.generation.status).toBe("READY");
        expect(superseded.activated).toBe(false);
        const activeAfterSupersededBuild = await fixture.db.pool.query<{
          id: string;
        }>(
          `select id from embedding_generations
            where vault_id=$1 and status='ACTIVE'`,
          [fixture.vaultId],
        );
        expect(activeAfterSupersededBuild.rows).toEqual([
          { id: first.generation.generationId },
        ]);
        const markerAfterSupersededBuild = await fixture.db.pool.query<{
          corpus_revision: string;
          vector_revision: string | null;
        }>(
          `select corpus_revision,vector_revision
             from vault_index_revisions
            where space_id=$1 and vault_id=$2`,
          [fixture.spaceId, fixture.vaultId],
        );
        expect(markerAfterSupersededBuild.rows[0]).toEqual({
          corpus_revision: revision3,
          vector_revision: null,
        });
      } finally {
        await cleanupFixture(fixture);
      }
    },
  );

  it.skipIf(!databaseUrl)(
    "keeps the previous ACTIVE generation during build, activates atomically, and fails safely",
    async () => {
      if (!databaseUrl) return;
      const fixture = await createFixture(databaseUrl);
      const initialProvider = stubProvider({ descriptor: descriptor() });
      const nextDescriptor = descriptor({
        dimensions: 8,
        inputStrategy: "passage-prefix-v2",
        configurationVersion: "integration-test-config-v2",
      });
      const blockingProvider = stubProvider({
        descriptor: nextDescriptor,
        blockUntilReleased: true,
      });
      const failedProvider = stubProvider({
        descriptor: descriptor({
          dimensions: 8,
          inputStrategy: "passage-prefix-v3",
          configurationVersion: "integration-test-config-failed",
        }),
        failure: new Error("TEST_PROVIDER_FAILURE"),
      });
      const wrongDimensionProvider = stubProvider({
        descriptor: descriptor({
          dimensions: 8,
          inputStrategy: "passage-prefix-v4",
          configurationVersion: "integration-test-config-wrong-dimension",
        }),
        outputDimensions: 4,
      });
      const revision1 = "embedding-index-revision-1";
      const revision2 = "embedding-index-revision-2";
      const revision3 = "embedding-index-revision-3";
      const revision4 = "embedding-index-revision-4";
      try {
        await prepareRevision(fixture, revision1);
        const initial = await buildEmbeddingIndex(fixture.db, {
          spaceId: fixture.spaceId,
          vaultId: fixture.vaultId,
          corpusRevision: revision1,
          provider: initialProvider,
          activate: true,
        });
        expect(initial.generation.status).toBe("ACTIVE");

        await prepareRevision(fixture, revision2);
        const buildingPromise = buildEmbeddingIndex(fixture.db, {
          spaceId: fixture.spaceId,
          vaultId: fixture.vaultId,
          corpusRevision: revision2,
          provider: blockingProvider,
          activate: true,
        });
        await blockingProvider.started;

        const duringBuild = await fixture.db.pool.query<{
          id: string;
          status: string;
        }>(
          `select id,status from embedding_generations
             where vault_id=$1 order by created_at asc`,
          [fixture.vaultId],
        );
        expect(duringBuild.rows).toEqual([
          { id: initial.generation.generationId, status: "ACTIVE" },
          { id: expect.any(String), status: "BUILDING" },
        ]);
        expect(
          duringBuild.rows.some(
            (row) =>
              row.id === initial.generation.generationId &&
              row.status === "ACTIVE",
          ),
        ).toBe(true);
        expect(
          (
            await fixture.db.pool.query(
              `select count(*)::int as count from embedding_generations
                where vault_id=$1 and status='ACTIVE'`,
              [fixture.vaultId],
            )
          ).rows[0]?.count,
        ).toBe(1);

        blockingProvider.release();
        const activated = await buildingPromise;
        expect(activated.generation.status).toBe("ACTIVE");
        expect(activated.generation.dimensions).toBe(8);
        expect(activated.generation.inputStrategy).toBe("passage-prefix-v2");
        expect(activated.generation.configurationVersion).toBe(
          "integration-test-config-v2",
        );
        expect(activated.generation.configurationHash).toBe(
          configurationHashForDescriptor(nextDescriptor),
        );
        expect(blockingProvider.calls).toBe(1);
        expect(blockingProvider.roles).toEqual(["passage"]);
        expect(
          (
            await fixture.db.pool.query(
              `select status from embedding_generations where id=$1`,
              [initial.generation.generationId],
            )
          ).rows[0]?.status,
        ).toBe("RETIRED");
        expect(
          (
            await fixture.db.pool.query(
              `select count(*)::int as count,
                      min(embedding_dimensions)::int as dimensions
                 from unit_embeddings where generation_id=$1`,
              [activated.generation.generationId],
            )
          ).rows[0],
        ).toEqual({ count: 2, dimensions: 8 });

        await prepareRevision(fixture, revision3);
        await expect(
          buildEmbeddingIndex(fixture.db, {
            spaceId: fixture.spaceId,
            vaultId: fixture.vaultId,
            corpusRevision: revision3,
            provider: failedProvider,
            activate: true,
          }),
        ).rejects.toThrow("TEST_PROVIDER_FAILURE");
        const failedGeneration = await fixture.db.pool.query<{
          status: string;
          failure_reason: string;
          dimensions: number;
          configuration_version: string;
        }>(
          `select status,failure_reason,dimensions,configuration_version
             from embedding_generations
            where vault_id=$1 and corpus_revision=$2`,
          [fixture.vaultId, revision3],
        );
        expect(failedGeneration.rows[0]).toMatchObject({
          status: "FAILED",
          failure_reason: "EMBEDDING_BUILD_FAILED",
          dimensions: 8,
          configuration_version: "integration-test-config-failed",
        });
        expect(
          (
            await fixture.db.pool.query(
              `select id,status from embedding_generations
                where vault_id=$1 and status='ACTIVE'`,
              [fixture.vaultId],
            )
          ).rows,
        ).toEqual([
          { id: activated.generation.generationId, status: "ACTIVE" },
        ]);

        // Provider output must match the persisted descriptor dimension. A
        // malformed generation is FAILED and cannot replace the active one.
        await prepareRevision(fixture, revision4);
        await expect(
          buildEmbeddingIndex(fixture.db, {
            spaceId: fixture.spaceId,
            vaultId: fixture.vaultId,
            corpusRevision: revision4,
            provider: wrongDimensionProvider,
            activate: true,
          }),
        ).rejects.toThrow("EMBEDDING_DIMENSION_MISMATCH");
        expect(
          (
            await fixture.db.pool.query(
              `select status from embedding_generations
                where vault_id=$1 and corpus_revision=$2`,
              [fixture.vaultId, revision4],
            )
          ).rows[0]?.status,
        ).toBe("FAILED");
        expect(
          (
            await fixture.db.pool.query(
              `select count(*)::int as count from embedding_generations
                where vault_id=$1 and status='ACTIVE'`,
              [fixture.vaultId],
            )
          ).rows[0]?.count,
        ).toBe(1);

        // Rolling the structural marker back to R1 reuses and reactivates the
        // complete matching generation; no knowledge or derived vector rows
        // need to be fabricated again.
        await prepareRevision(fixture, revision1);
        const rollback = await buildEmbeddingIndex(fixture.db, {
          spaceId: fixture.spaceId,
          vaultId: fixture.vaultId,
          corpusRevision: revision1,
          provider: initialProvider,
          activate: true,
        });
        expect(rollback.generation.generationId).toBe(
          initial.generation.generationId,
        );
        expect(rollback.generation.status).toBe("ACTIVE");
        expect(rollback.activated).toBe(true);
        expect(rollback.embeddingsCreated).toBe(0);
        expect(rollback.embeddingsReused).toBe(2);
        expect(initialProvider.calls).toBe(1);
        expect(
          (
            await fixture.db.pool.query(
              `select status from embedding_generations where id=$1`,
              [activated.generation.generationId],
            )
          ).rows[0]?.status,
        ).toBe("RETIRED");
      } finally {
        blockingProvider.release();
        await cleanupFixture(fixture);
      }
    },
  );

  it.skipIf(!databaseUrl)(
    "rejects an incomplete ACTIVE generation and rebuilds deleted derived vectors",
    async () => {
      if (!databaseUrl) return;
      const fixture = await createFixture(databaseUrl);
      const provider = stubProvider({ descriptor: descriptor() });
      const revision = "embedding-index-revision-1";
      try {
        await prepareRevision(fixture, revision);
        const initial = await buildEmbeddingIndex(fixture.db, {
          spaceId: fixture.spaceId,
          vaultId: fixture.vaultId,
          corpusRevision: revision,
          provider,
          activate: true,
        });
        expect(initial.generation.status).toBe("ACTIVE");
        expect(provider.calls).toBe(1);

        await fixture.db.pool.query(
          `delete from unit_embeddings
            where generation_id=$1 and unit_id=$2`,
          [initial.generation.generationId, fixture.unitIds[0]],
        );

        const manager = new EmbeddingGenerationManager(fixture.db);
        await expect(
          manager.markReady(initial.generation.generationId, 2, {
            spaceId: fixture.spaceId,
            vaultId: fixture.vaultId,
            corpusRevision: revision,
          }),
        ).rejects.toThrow("EMBEDDING_GENERATION_INCOMPLETE");
        await expect(
          manager.activate(initial.generation.generationId, {
            spaceId: fixture.spaceId,
            vaultId: fixture.vaultId,
            corpusRevision: revision,
          }),
        ).rejects.toThrow("EMBEDDING_GENERATION_INCOMPLETE");

        const repaired = await buildEmbeddingIndex(fixture.db, {
          spaceId: fixture.spaceId,
          vaultId: fixture.vaultId,
          corpusRevision: revision,
          provider,
          activate: true,
        });
        expect(repaired.generation.generationId).toBe(
          initial.generation.generationId,
        );
        expect(repaired.generation.status).toBe("ACTIVE");
        expect(repaired.embeddingsReused).toBe(1);
        expect(repaired.embeddingsCreated).toBe(1);
        expect(provider.calls).toBe(2);
        expect(
          (
            await fixture.db.pool.query(
              `select count(*)::int count from unit_embeddings
                where generation_id=$1`,
              [initial.generation.generationId],
            )
          ).rows[0]?.count,
        ).toBe(2);

        const partial = await manager.request({
          spaceId: fixture.spaceId,
          vaultId: fixture.vaultId,
          corpusRevision: revision,
          descriptor: descriptor({
            configurationVersion: "integration-test-partial-v1",
          }),
        });
        await manager.beginBuild(partial.generationId);
        await manager.writeEmbedding({
          generationId: partial.generationId,
          unitId: fixture.unitIds[0] as string,
          contentHash: fixture.unitHashes[0] as string,
          embedding: vector(4, 0.5),
        });
        await expect(manager.markReady(partial.generationId)).rejects.toThrow(
          "EMBEDDING_GENERATION_INCOMPLETE",
        );
      } finally {
        await cleanupFixture(fixture);
      }
    },
  );
});
