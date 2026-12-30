import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  assertTestDatabaseSafety,
  Postgres,
  type PostgresPoolClient,
} from "@akp/postgres";
import { runDoctor } from "../../cli/src/operator/doctor.js";

const databaseUrl = process.env.DATABASE_URL ?? "";
const describeDb = databaseUrl ? describe : describe.skip;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

// What ended well leaves a record. The doctor kept calling it a failure, and
// a failure that never goes away is one that nobody looks at.
describeDb("doctor after something was put right", () => {
  const spaceId = randomUUID();
  const vaultId = randomUUID();
  let db: Postgres;
  let client: PostgresPoolClient;

  const check = async (id: string) =>
    (
      await runDoctor(
        { pool: client, health: async () => true } as unknown as Postgres,
        { AKP_RAW_ENDPOINT: "http://127.0.0.1:1" },
      )
    ).checks.find((one) => one.id === id)!;

  beforeAll(async () => {
    assertTestDatabaseSafety(databaseUrl);
    db = new Postgres(databaseUrl);
    client = await db.pool.connect();
    // Rows only need to exist, and none of them stays.
    await client.query("begin");
    await client.query("set local session_replication_role = replica");
    for (const table of [
      "embedding_generations",
      "unit_embeddings",
      "agent_sessions",
      "source_connector_events",
      "derived_truth_projection_items",
      "truth_support_sets",
    ])
      await client.query(`delete from ${table}`);
  });

  afterAll(async () => {
    await client.query("rollback");
    client.release();
    await db.close();
  });

  const generation = async (status: string, minute: number) => {
    const id = randomUUID();
    await client.query(
      `insert into embedding_generations(
         id,space_id,vault_id,provider,model,model_revision,dimensions,
         normalization,configuration_version,corpus_revision,status,created_at,
         input_strategy,runtime,configuration_hash)
       values($1,$2,$3,'local','m','1',3,'L2','1',$4,$5,
              now()+make_interval(mins=>$6),'body','{}',$7)`,
      [id, spaceId, vaultId, `r${minute}`, status, minute, sha(id)],
    );
    return id;
  };

  it("counts a failed vector build until a later one goes well", async () => {
    await generation("FAILED", 1);
    expect((await check("vector-generation")).status).toBe("FAIL");
    await generation("STALE", 2);
    await generation("ACTIVE", 3);
    expect((await check("vector-generation")).status).toBe("OK");
  });

  it("does not ask finished work to follow the present revision", async () => {
    await client.query(
      `insert into agent_sessions(space_id,vault_id,purpose,context_budget,state)
       values($1,$2,'done',1000,'{"workStatus":"COMPLETED"}')`,
      [spaceId, vaultId],
    );
    expect((await check("context-revision-parity")).status).toBe("OK");
  });

  it("does not count the events of a tool that was disconnected", async () => {
    const connector = async (state: string) => {
      const id = randomUUID();
      await client.query(
        `insert into source_connector_registrations(
           id,space_id,vault_id,connector_key,source_system,descriptor,state,
           connector_mode,credential_ref)
         values($1,$2,$3,$4,'jira','{}',$5,'PROVIDER_PULL','JIRA_TOKEN')`,
        [id, spaceId, vaultId, id, state],
      );
      await client.query(
        `insert into source_connector_events(
           connector_id,event_id,sequence,operation,object_type,object_id,
           source_version,permission_fidelity,payload_hash,status,
           apply_attempts,max_apply_attempts,occurred_at)
         values($1,'e',1,'UPSERT','ISSUE','A-1','1','NONE',$2,'PENDING',5,5,
                now())`,
        [id, sha(id)],
      );
    };
    await connector("DISABLED");
    expect((await check("connectors")).status).toBe("OK");
    await connector("ACTIVE");
    expect((await check("connectors")).status).toBe("FAIL");
  });

  it("minds a text that lost its support only while it can be found", async () => {
    const generationId = await generation("READY", 4);
    const unitId = randomUUID();
    await client.query(
      `insert into derived_truth_projection_items(
         projection_revision_id,space_id,vault_id,derived_store_kind,
         derived_item_ref,state,valid,truth_revision_hash,truth_revision_seq,
         evaluated_valid_at)
       values($1,$2,$3,'VECTOR',$4,'UNSUPPORTED',false,$5,1,now())`,
      [
        randomUUID(),
        spaceId,
        vaultId,
        `vector:${generationId}:${unitId}`,
        sha("truth"),
      ],
    );
    expect((await check("truth-index")).status).not.toBe("FAIL");
    await client.query(
      `insert into unit_embeddings(
         generation_id,unit_id,content_hash,embedding,embedding_dimensions)
       values($1,$2,$3,'[1,0,0]',3)`,
      [generationId, unitId, sha("text")],
    );
    expect((await check("truth-index")).status).toBe("FAIL");
  });
});
