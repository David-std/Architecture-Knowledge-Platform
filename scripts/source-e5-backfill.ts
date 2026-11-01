import { Postgres } from "../packages/postgres/src/index.js";
import { indexSourceProjectionE5 } from "../packages/indexing/src/source-e5-index.js";
import { LocalSemanticEmbeddingAdapter } from "../packages/retrieval/src/local-semantic-embedding.js";

const databaseUrl = process.env.DATABASE_URL;
const vaultId = process.env.AKP_SOURCE_E5_VAULT_ID;
if (
  !databaseUrl ||
  !vaultId ||
  process.env.AKP_SOURCE_VECTOR_ENABLED !== "true"
)
  throw new Error(
    "Explicit DATABASE_URL, AKP_SOURCE_E5_VAULT_ID and AKP_SOURCE_VECTOR_ENABLED=true required",
  );
// Do not allow this operator backfill script against remote databases.
const url = new URL(databaseUrl);
if (!["127.0.0.1", "localhost", "::1"].includes(url.hostname))
  throw new Error("SOURCE_E5_BACKFILL_LOCAL_DATABASE_ONLY");
const db = new Postgres(databaseUrl);
const adapter = new LocalSemanticEmbeddingAdapter({
  localFilesOnly: true,
  maxBatchSize: 16,
});
try {
  const artifacts = await db.pool.query<{ id: string; title: string }>(
    `select a.id,s.title from source_artifacts a
      join sources s on s.id=a.source_id
     where s.vault_id=$1 and ($2::text is null or s.title=$2)
       and s.status='ACTIVE' and a.kind='document-artifact'
       and a.source_hash=s.sha256
       and a.id=(select current.id from source_artifacts current
                 where current.source_id=s.id and current.kind='document-artifact'
                 order by current.created_at desc,current.id desc limit 1)
     order by s.title`,
    [vaultId, process.env.AKP_SOURCE_E5_FAMILY ?? null],
  );
  const max = Number(
    process.env.AKP_SOURCE_E5_MAX_ARTIFACTS ?? artifacts.rows.length,
  );
  if (!Number.isSafeInteger(max) || max < 1)
    throw new Error("INVALID_E5_MAX_ARTIFACTS");
  console.log(
    "SOURCE_E5_ARTIFACTS",
    artifacts.rows.length,
    "SELECTED",
    Math.min(max, artifacts.rows.length),
  );
  for (const a of artifacts.rows.slice(0, max)) {
    const started = Date.now();
    const result = await indexSourceProjectionE5(db, a.id, adapter);
    console.log(
      "SOURCE_E5_INDEXED",
      a.title,
      result.units,
      "REUSED",
      result.reused,
      "MS",
      Date.now() - started,
    );
  }
} finally {
  await adapter.dispose();
  await db.close();
}
