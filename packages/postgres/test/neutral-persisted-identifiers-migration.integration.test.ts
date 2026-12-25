import { randomUUID } from "node:crypto";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applySchemaMigrations,
  assertTestDatabaseSafety,
} from "../src/index.js";

const databaseUrl = process.env.DATABASE_URL ?? "";
const describeDb = databaseUrl ? describe : describe.skip;
const migrationsDirectory = path.resolve(
  import.meta.dirname,
  "../../../db/migrations",
);
const renameMigration = "112_neutral_persisted_identifiers.sql";

// The upgrade is exercised on its own throwaway database: migrations up to
// the rename, rows written under the old identifiers, then the rename.
describeDb("neutral persisted identifiers migration", () => {
  const databaseName = `akp_identifier_rename_test_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  // Vitest collects a skipped suite by running this body, so without
  // DATABASE_URL a placeholder is parsed instead of failing collection.
  const target = new URL(databaseUrl || "postgres://unset/");
  target.pathname = `/${databaseName}`;
  let directory = "";

  beforeAll(async () => {
    assertTestDatabaseSafety(databaseUrl);
    const admin = new pg.Client({ connectionString: databaseUrl });
    await admin.connect();
    try {
      await admin.query(`create database ${databaseName}`);
    } finally {
      await admin.end();
    }
    directory = await mkdtemp(path.join(tmpdir(), "akp-identifier-rename-"));
    for (const name of await readdir(migrationsDirectory)) {
      if (name.endsWith(".sql") && name < renameMigration)
        await copyFile(
          path.join(migrationsDirectory, name),
          path.join(directory, name),
        );
    }
  });

  afterAll(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
    const admin = new pg.Client({ connectionString: databaseUrl });
    await admin.connect();
    try {
      await admin.query(`drop database if exists ${databaseName} with (force)`);
    } finally {
      await admin.end();
    }
  });

  it("keeps every row and leaves no stage-labelled identifier", async () => {
    await applySchemaMigrations({
      databaseUrl: target.toString(),
      migrationsDirectory: directory,
    });
    const client = new pg.Client({ connectionString: target.toString() });
    await client.connect();
    try {
      // Rows only need to exist, not to reference real documents.
      await client.query("set session_replication_role = replica");
      const hash = "a".repeat(64);
      await client.query(
        `insert into s2_reviewed_source_propositions(
           space_id,vault_id,document_id,document_path,document_revision,
           source_id,source_sha256,question_text,question_sha256,excerpt,
           excerpt_sha256,query_proposition,source_proposition,proposed_by)
         values($1,$1,$1,'a.md','r1',$1,$2,'q',$2,'e',$2,'{}','{}',$1)`,
        [randomUUID(), hash],
      );
      for (const transformerId of [
        "s2-bounded-question-candidate-probes-v1",
        "other-transformer-v1",
      ])
        await client.query(
          `insert into retrieval_query_traces(
             space_id,original_query,original_query_hash,transformer_id,
             transform_kind,variants,variant_count,vault_ids)
           values($1,'q',$2,$3,'MULTI_QUERY','[]',0,array[$1]::uuid[])`,
          [randomUUID(), hash, transformerId],
        );
      await client.query("set session_replication_role = origin");

      const outcome = await applySchemaMigrations({
        databaseUrl: target.toString(),
        migrationsDirectory,
      });
      expect(outcome.applied).toContain(renameMigration);

      const tables = await client.query<{
        old: string | null;
        renamed: string | null;
      }>(
        `select to_regclass('public.s2_reviewed_source_propositions')::text as old,
                to_regclass('public.reviewed_source_propositions')::text as renamed`,
      );
      expect(tables.rows[0]).toEqual({
        old: null,
        renamed: "reviewed_source_propositions",
      });
      const rows = await client.query<{ count: string }>(
        "select count(*) from reviewed_source_propositions",
      );
      expect(rows.rows[0]!.count).toBe("1");
      const labelled = await client.query<{ name: string }>(
        `select conname as name from pg_constraint
           where conrelid = 'public.reviewed_source_propositions'::regclass
         union all
         select indexname from pg_indexes
           where tablename = 'reviewed_source_propositions'`,
      );
      expect(labelled.rows.length).toBeGreaterThan(0);
      expect(labelled.rows.filter((row) => row.name.startsWith("s2_"))).toEqual(
        [],
      );
      const traces = await client.query<{ transformer_id: string }>(
        "select transformer_id from retrieval_query_traces order by transformer_id",
      );
      expect(traces.rows.map((row) => row.transformer_id)).toEqual([
        "bounded-question-candidate-probes-v2",
        "other-transformer-v1",
      ]);
    } finally {
      await client.end();
    }
  });
});
