import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Postgres } from "@akp/postgres";
import { createIndexEventHandlers } from "../src/event-handlers.js";
import type { EventHandlers } from "../src/event-worker.js";

const databaseUrl = process.env.DATABASE_URL;
const describeDb = databaseUrl ? describe : describe.skip;

type IndexEvent = Parameters<
  NonNullable<EventHandlers["VectorIndexUpdateRequested"]>
>[0];

describeDb("vector freshness marker", () => {
  let db: Postgres;
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const vaultId = randomUUID();
  const corpusRevision = `composite:${randomUUID()}`;
  const previousVectorFlag = process.env.AKP_VECTOR_ENABLED;

  const request = (): IndexEvent => ({
    eventId: randomUUID(),
    eventType: "VectorIndexUpdateRequested",
    eventVersion: 1,
    resourceId: vaultId,
    organizationId,
    spaceId,
    vaultId,
    correlationId: "vector-freshness",
    causationId: null,
    occurredAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    payload: {},
  });

  const vectorRevision = async (): Promise<string | null> =>
    (
      await db.pool.query<{ vector_revision: string | null }>(
        "select vector_revision from vault_index_revisions where vault_id=$1",
        [vaultId],
      )
    ).rows[0]?.vector_revision ?? null;

  beforeAll(async () => {
    process.env.AKP_VECTOR_ENABLED = "true";
    db = new Postgres(databaseUrl!);
    await db.pool.query(
      "insert into organizations(id,slug,name) values($1,$2,$3)",
      [organizationId, `vector-fresh-${organizationId.slice(0, 8)}`, "Vector"],
    );
    await db.pool.query(
      `insert into spaces(
         id,organization_id,slug,name,visibility,knowledge_repo_path
       ) values($1,$2,$3,$4,'PRIVATE',$5)`,
      [
        spaceId,
        organizationId,
        `vector-fresh-${spaceId.slice(0, 8)}`,
        "Vector",
        `test/${spaceId}`,
      ],
    );
    await db.pool.query(
      `insert into vaults(
         id,space_id,canonical_path,name,read_only,current_revision,
         vault_key,local_path
       ) values($1,$2,$3,$4,true,'rev-1',$5,$3)`,
      [
        vaultId,
        spaceId,
        `test/vector-fresh/${vaultId}`,
        "Vector vault",
        `vector-fresh-${vaultId}`,
      ],
    );
    await db.pool.query(
      `insert into vault_index_revisions(
         space_id,vault_id,corpus_revision,lexical_revision,graph_revision,
         context_pack_revision,status,warnings
       ) values($1,$2,$3,$3,$3,$3,'DEGRADED','["VECTOR_BUILD_FAILED"]')`,
      [spaceId, vaultId, corpusRevision],
    );
  });

  afterAll(async () => {
    if (previousVectorFlag === undefined) delete process.env.AKP_VECTOR_ENABLED;
    else process.env.AKP_VECTOR_ENABLED = previousVectorFlag;
    if (!db) return;
    await db.pool.query("delete from assurance_runs where vault_id=$1", [
      vaultId,
    ]);
    await db.pool.query("delete from embedding_generations where vault_id=$1", [
      vaultId,
    ]);
    await db.pool.query("delete from vault_index_revisions where vault_id=$1", [
      vaultId,
    ]);
    await db.pool.query("delete from vaults where id=$1", [vaultId]);
    await db.pool.query("delete from spaces where id=$1", [spaceId]);
    await db.pool.query("delete from organizations where id=$1", [
      organizationId,
    ]);
    await db.close();
  });

  it("does not advertise a revision whose embedding build failed", async () => {
    const handlers = createIndexEventHandlers(db, {} as never);
    await handlers.VectorIndexUpdateRequested!(request());
    expect(await vectorRevision()).toBeNull();

    // A generation that never became ACTIVE does not count either.
    const generation = await db.pool.query<{ id: string }>(
      `insert into embedding_generations(
         space_id,vault_id,provider,model,model_revision,dimensions,
         normalization,configuration_version,corpus_revision,status
       ) values($1,$2,'test','test-model','r1',3,'l2','v1',$3,'BUILDING')
       returning id`,
      [spaceId, vaultId, corpusRevision],
    );
    await handlers.VectorIndexUpdateRequested!(request());
    expect(await vectorRevision()).toBeNull();

    const id = generation.rows[0]!.id;
    await db.pool.query(
      "update embedding_generations set status='READY' where id=$1",
      [id],
    );
    await db.pool.query("select * from akp_activate_embedding_generation($1)", [
      id,
    ]);
    await handlers.VectorIndexUpdateRequested!(request());
    expect(await vectorRevision()).toBe(corpusRevision);
  });
});
