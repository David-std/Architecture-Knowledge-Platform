import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Postgres,
  readPaidModelCalls,
  setPaidModelCallsLimit,
  watchedModelCall,
} from "../src/index.js";

let db: Postgres;
const spaceId = randomUUID();

describe.skipIf(!process.env.DATABASE_URL)("limit of paid calls", () => {
  beforeAll(async () => {
    db = new Postgres(process.env.DATABASE_URL!);
    await db.pool.query(
      `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
     select $1,id,$2,'Paid models','PRIVATE',$2 from organizations limit 1`,
      [spaceId, `paid-${spaceId.slice(0, 8)}`],
    );
    for (const [role, kind, model] of [
      ["ANSWER_WRITER", "ANTHROPIC", "a-paid-one"],
      ["SOURCE_SCREENING", "ASSISTANT", "assistant"],
    ])
      await db.pool.query(
        "insert into space_model_roles(space_id,role,provider_kind,model) values($1,$2,$3,$4)",
        [spaceId, role, kind, model],
      );
  });

  afterAll(async () => {
    await db.pool.query("delete from spaces where id=$1", [spaceId]);
    await db.close();
  });

  it("stops the paid calls at the limit, also when many come at once", async () => {
    let made = 0;
    const ask = (role = "ANSWER_WRITER", model = "a-paid-one") =>
      watchedModelCall(db, { spaceId, role, model }, async () => (made += 1));
    await ask();
    expect(await readPaidModelCalls(db, spaceId)).toEqual({
      calls: 1,
      limit: null,
    });
    await setPaidModelCallsLimit(db, { spaceId, limit: 4 });
    const many = await Promise.allSettled(
      Array.from({ length: 8 }, () => ask()),
    );
    expect(many.filter(({ status }) => status === "fulfilled")).toHaveLength(3);
    expect(
      many.flatMap((one) =>
        one.status === "rejected" ? [String(one.reason.message)] : [],
      ),
    ).toEqual(Array(5).fill("MODEL_LIMIT_REACHED"));
    // Nothing was asked of the service for those.
    expect(made).toBe(4);
    // What costs nothing goes on, and is not counted.
    await ask("SOURCE_SCREENING", "assistant");
    expect((await readPaidModelCalls(db, spaceId)).calls).toBe(4);
    const { rows } = await db.pool.query(
      "select last_error from model_role_uses where space_id=$1 and role='ANSWER_WRITER'",
      [spaceId],
    );
    expect(rows[0].last_error).toBe("MODEL_LIMIT_REACHED");
    await setPaidModelCallsLimit(db, { spaceId, limit: 0 });
    await expect(ask()).rejects.toThrow("MODEL_LIMIT_REACHED");
    await setPaidModelCallsLimit(db, { spaceId, limit: null });
    await ask();
    expect((await readPaidModelCalls(db, spaceId)).calls).toBe(5);
  });
});
