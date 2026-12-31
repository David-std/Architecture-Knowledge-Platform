import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applySchemaMigrations,
  assertTestDatabaseSafety,
  countMatchingSourceProjectionUnits,
  Postgres,
  searchBm25KnowledgeUnits,
  searchLexicalKnowledgeDocuments,
  searchRawSourceDocuments,
  type KnowledgeRetrievalScope,
} from "../src/index.js";

const databaseUrl = process.env.DATABASE_URL ?? "";
const describeDb = databaseUrl ? describe : describe.skip;
const migrationsDirectory = path.resolve(
  import.meta.dirname,
  "../../../db/migrations",
);
const accentMigration = "140_search_ignores_accents.sql";
const vectors = `
  select 'documents' as source,to_jsonb(d)-'search_vector' as value
    from knowledge_documents d where path='plain.md'
  union all
  select 'units',to_jsonb(u)-'search_vector'
    from knowledge_units u join knowledge_documents d on d.id=u.document_id
   where d.path='plain.md'`;

// The upgrade runs on its own throwaway database, with documents already
// indexed: they must be found without adding them again.
describeDb("search without accents", () => {
  const databaseName = `akp_accents_test_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const target = new URL(databaseUrl || "postgres://unset/");
  target.pathname = `/${databaseName}`;
  const vaultId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const spaceId = randomUUID();
  const sourceId = randomUUID();
  const artifactId = randomUUID();
  const hash = "a".repeat(64);
  const passage = "La garantía cubre tres años.";
  const passageHash = createHash("sha256").update(passage).digest("hex");
  const documents = {
    accented: randomUUID(),
    unaccented: randomUUID(),
    plain: randomUUID(),
  };
  const scope: KnowledgeRetrievalScope = {
    spaceId,
    vaultIds: [vaultId],
    minimumTrustRank: 0,
    documentScopeJson: JSON.stringify([
      { vault_id: vaultId, path_prefix: null },
    ]),
    rawAuthorizationJson: null,
  };
  let directory = "";
  let db: Postgres;
  let before: unknown[] = [];

  beforeAll(async () => {
    assertTestDatabaseSafety(databaseUrl);
    const admin = new pg.Client({ connectionString: databaseUrl });
    await admin.connect();
    try {
      await admin.query(`create database ${databaseName}`);
    } finally {
      await admin.end();
    }
    directory = await mkdtemp(path.join(tmpdir(), "akp-accents-"));
    for (const name of await readdir(migrationsDirectory))
      if (name.endsWith(".sql") && name < accentMigration)
        await copyFile(
          path.join(migrationsDirectory, name),
          path.join(directory, name),
        );
    await applySchemaMigrations({
      databaseUrl: target.toString(),
      migrationsDirectory: directory,
    });
    const client = new pg.Client({ connectionString: target.toString() });
    await client.connect();
    try {
      // Rows only need to exist, not to reference real spaces and sources.
      await client.query("set session_replication_role = replica");
      await client.query(
        `insert into vault_index_revisions(
           space_id,vault_id,corpus_revision,lexical_revision,status,warnings)
         values($1,$2,'r1','r1','CONSISTENT','[]')`,
        [spaceId, vaultId],
      );
      for (const [id, name, layer, title, body] of [
        [
          documents.accented,
          "accented.md",
          "resource",
          "Política de devoluciones",
          "El cálculo del reembolso dura ocho días.",
        ],
        [
          documents.unaccented,
          "unaccented.md",
          "concept",
          "Facturacion electronica",
          "La facturacion se envia cada noche.",
        ],
        [
          documents.plain,
          "plain.md",
          "concept",
          "InvoiceGateway retry limits",
          "Retries stop after 5 attempts.",
        ],
      ] as const) {
        await client.query(
          `insert into knowledge_documents(
             id,space_id,vault_id,path,title,type,lifecycle,trust_tier,
             current_revision,body_cache,frontmatter,layer,content_hash,
             token_estimate,raw_links)
           values($1,$2,$3,$4,$5,'concept','ACTIVE','HUMAN_REVIEWED','r1',$6,
                  '{}',$7,$8,20,'[]')`,
          [id, spaceId, vaultId, name, title, body, layer, hash],
        );
        await client.query(
          `insert into knowledge_units(
             document_id,space_id,vault_id,unit_key,unit_type,heading_path,
             body,content_hash,corpus_revision,lifecycle,trust_tier,
             document_revision)
           values($1,$2,$3,'u1','SECTION',array[$4],$5,$6,'r1','ACTIVE',
                  'HUMAN_REVIEWED','r1')`,
          [id, spaceId, vaultId, title, body, hash],
        );
      }
      await client.query(
        `insert into sources(id,space_id,source_uri,sha256,byte_size,object_key)
         values($1,$2,'file:///g.md',$3,10,'o')`,
        [sourceId, spaceId, hash],
      );
      await client.query(
        `insert into source_artifacts(
           id,source_id,kind,object_key,source_hash,extractor,
           extractor_version,quality,artifact_schema_version,
           configuration_hash,structured_content_hash,document_artifact,
           source_markdown,source_markdown_hash,
           source_markdown_renderer_version)
         values($1,$2,'document-artifact','k',$3,'e','1','HIGH','1.0',$3,$3,
                $4,$5,$6,'1.0')`,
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
          passageHash,
        ],
      );
      await client.query(
        `insert into source_projection_units(
           source_artifact_id,source_id,source_sha256,markdown_sha256,unit_key,
           unit_type,heading_path,body,body_sha256,source_span_sha256,locator,
           structural_order)
         values($1,$2,$3,$5,'u1','SECTION','{}',$4,$5,$3,'{}',0)`,
        [artifactId, sourceId, hash, passage, passageHash],
      );
      before = (await client.query(vectors)).rows;
    } finally {
      await client.end();
    }
    await applySchemaMigrations({
      databaseUrl: target.toString(),
      migrationsDirectory,
    });
    db = new Postgres(target.toString());
  }, 120_000);

  afterAll(async () => {
    await db?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
    const admin = new pg.Client({ connectionString: databaseUrl });
    await admin.connect();
    try {
      await admin.query(`drop database if exists ${databaseName} with (force)`);
    } finally {
      await admin.end();
    }
  });

  const termsOf = (query: string) =>
    query
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .split(" ")
      .map((form) => ({ forms: [form] }));
  const lexical = async (query: string, orTerms: string | null = null) =>
    (
      await searchLexicalKnowledgeDocuments(db, scope, {
        query,
        terms: termsOf(query),
        limit: 5,
        orTerms,
        unitOnly: orTerms !== null,
        unitsPerDocument: 1,
        structuredRowContext: false,
      })
    ).map((row) => row.id);

  it.each([
    ["politica devoluciones", "accented"],
    ["POLÍTICA DEVOLUCIONES", "accented"],
    ["poli\u0301tica devoluciones", "accented"],
    ["facturación electrónica", "unaccented"],
  ] as const)("finds a document asked for as %s", async (query, key) => {
    expect(await lexical(query)).toEqual([documents[key]]);
    const units = await searchBm25KnowledgeUnits(db, scope, {
      terms: termsOf(query),
      limit: 5,
    });
    expect(units.map((row) => row.id)).toEqual([documents[key]]);
  });

  it("finds it by some of its words, and inside added originals", async () => {
    expect(await lexical("x", "(calculo & reembolso)")).toEqual([
      documents.accented,
    ]);
    const originals = await searchRawSourceDocuments(db, scope, {
      query: "calculo reembolso",
      limit: 5,
      rawScopesJson: scope.documentScopeJson,
    });
    expect(originals.map((row) => row.id)).toEqual([documents.accented]);
    expect(
      await countMatchingSourceProjectionUnits(db, {
        artifactId,
        sourceId,
        sourceSha256: hash,
        markdownSha256: passageHash,
        queryTerms: "garantia & anos",
      }),
    ).toBe(1);
  });

  it("leaves the vectors of text without accents as they were", async () => {
    const after = await db.pool.query(vectors);
    expect(before).toHaveLength(2);
    expect(after.rows).toEqual(before);
  });

  it("takes a text with more different words than a vector holds", async () => {
    const codes = (count: number) =>
      Array.from({ length: count }, (_, index) => `código${index + 100_000}`);
    const read = async (text: string) => {
      const result = await db.pool.query<{ words: string[] }>(
        "select tsvector_to_array(akp_search_vector($1)) words",
        [text],
      );
      return result.rows[0]!.words;
    };
    // Everything while it fits, and never half a word.
    expect(await read(codes(20_000).join(" "))).toHaveLength(20_000);
    const long = new Set(await read(codes(100_000).join(" ")));
    expect(long.size).toBeGreaterThan(20_000);
    expect([...long].filter((word) => !/^codigo\d{6}$/u.test(word))).toEqual(
      [],
    );
    // One such document used to stop the import of its whole base.
    await db.pool.query(
      "update knowledge_documents set body_cache=$2 where id=$1",
      [documents.unaccented, codes(100_000).join("\n")],
    );
    expect(await lexical("codigo100007")).toEqual([documents.unaccented]);
  });
});
