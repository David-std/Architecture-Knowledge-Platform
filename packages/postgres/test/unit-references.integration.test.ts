import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertTestDatabaseSafety, Postgres } from "../src/index.js";

const databaseUrl = process.env.DATABASE_URL ?? "";

describe.skipIf(!databaseUrl)("what points at a passage", () => {
  let db: Postgres;

  beforeAll(() => {
    assertTestDatabaseSafety(databaseUrl);
    db = new Postgres(databaseUrl);
  });
  afterAll(() => db.close());

  // Each publication deletes every passage of the revision before it, and
  // each deletion looks here. Without an index it reads the whole table.
  it("is found through an index", async () => {
    const { rows } = await db.pool.query<{ reference: string }>(
      `select c.conrelid::regclass||'.'||a.attname reference
         from pg_constraint c
         join pg_attribute a
           on a.attrelid=c.conrelid and a.attnum=c.conkey[1]
        where c.contype='f' and c.confrelid='knowledge_units'::regclass
          and not exists (
            select 1 from pg_index i
             where i.indrelid=c.conrelid and i.indkey[0]=a.attnum)`,
    );
    expect(rows.map((row) => row.reference)).toEqual([]);
  });
});
