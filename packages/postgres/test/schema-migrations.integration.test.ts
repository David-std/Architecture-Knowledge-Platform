import { copyFile, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Postgres,
  applySchemaMigrations,
  assertTestDatabaseSafety,
  provisionConfiguredApiToken,
  schemaMigrationChecksum,
} from "../src/index.js";

const databaseUrl = process.env.DATABASE_URL ?? "";
const describeDb = databaseUrl ? describe : describe.skip;
const migrationsDirectory = path.resolve(
  import.meta.dirname,
  "../../../db/migrations",
);
const temporaryDirectories: string[] = [];

afterAll(async () => {
  await Promise.all(
    temporaryDirectories.map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("schema migration checksum", () => {
  it("hashes the LF form so CRLF checkouts keep the same checksum", () => {
    expect(schemaMigrationChecksum("select 1;\r\nselect 2;\r\n")).toBe(
      schemaMigrationChecksum("select 1;\nselect 2;\n"),
    );
  });
});

describeDb("schema migrations", () => {
  // The runner opens its own client, so check the target here as the
  // Postgres pool would: never migrate a non-disposable database from a test.
  beforeAll(() => assertTestDatabaseSafety(databaseUrl));

  it("verifies every recorded migration and applies nothing on a migrated database", async () => {
    const files = (await readdir(migrationsDirectory)).filter((name) =>
      name.endsWith(".sql"),
    );
    const outcome = await applySchemaMigrations({
      databaseUrl,
      migrationsDirectory,
    });
    expect(outcome).toEqual({ applied: [], verified: files.length });
  });

  it("fails closed when an applied migration was edited", async () => {
    const [first] = (await readdir(migrationsDirectory))
      .filter((name) => name.endsWith(".sql"))
      .sort();
    const directory = await mkdtemp(path.join(tmpdir(), "akp-migrations-"));
    temporaryDirectories.push(directory);
    await copyFile(
      path.join(migrationsDirectory, first!),
      path.join(directory, first!),
    );
    await writeFile(
      path.join(directory, first!),
      "-- edited after it was applied\nselect 1;\n",
      { flag: "a" },
    );
    await expect(
      applySchemaMigrations({ databaseUrl, migrationsDirectory: directory }),
    ).rejects.toThrow(`Applied migration checksum changed: ${first}`);
    // The advisory lock is released: a normal run still completes.
    await expect(
      applySchemaMigrations({ databaseUrl, migrationsDirectory }),
    ).resolves.toMatchObject({ applied: [] });
  });

  it("stores only the token hash and restores a revoked configured token", async () => {
    const db = new Postgres(databaseUrl);
    const tokenHash =
      "f".repeat(48) + Date.now().toString(16).padStart(16, "0");
    const scopes = {
      spaces: [
        {
          spaceId: "00000000-0000-0000-0000-000000000003",
          pathPrefix: null,
          permissions: ["knowledge:read"],
        },
      ],
    };
    try {
      await provisionConfiguredApiToken(db, { tokenHash, scopes });
      await db.pool.query(
        "update api_tokens set revoked_at=now() where token_hash=$1",
        [tokenHash],
      );
      await provisionConfiguredApiToken(db, { tokenHash, scopes });
      const stored = await db.pool.query<{
        user_id: string;
        scopes: unknown;
        revoked_at: Date | null;
      }>(
        "select user_id,scopes,revoked_at from api_tokens where token_hash=$1",
        [tokenHash],
      );
      expect(stored.rows).toEqual([
        {
          user_id: "00000000-0000-0000-0000-000000000002",
          scopes,
          revoked_at: null,
        },
      ]);
    } finally {
      await db.pool.query("delete from api_tokens where token_hash=$1", [
        tokenHash,
      ]);
      await db.close();
    }
  });
});
