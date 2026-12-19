/**
 * Benchmark preparation for entity graph retrieval. Runs the product's
 * RELATION_EXTRACTOR prompt over every managed document of a bench database
 * with a local model, writes the grounded `entity_relations`,
 * `entity_concepts` and `entity_definitions` into the documents' frontmatter
 * of a COPY of that database, and rebuilds the relation, community and entity
 * graph projections there. The source database is never written.
 *
 * It writes the database projection only, not Git: use it on disposable
 * benchmark copies, never on a deployment.
 *
 *   tsx scripts/entity-graph-relation-bench.ts \
 *     --server postgres://akp:akp@127.0.0.1:55488/postgres \
 *     --source bench_db --copy bench_db_entity_graph \
 *     [--endpoint http://127.0.0.1:11439] [--model qwen2.5:7b-instruct] \
 *     [--api ollama|openai] [--concurrency 1] [--limit N] \
 *     [--request-timeout-ms 600000] [--reuse-copy] [--skip-extraction]
 *
 * `--copy` is created from `--source` as a template (the source must have no
 * open connections) unless `--reuse-copy` is given.
 *
 * The run is resumable: each extracted document is recorded in the copy's
 * `entity_graph_bench_progress` table, and a document is skipped when it is
 * recorded there as done or its frontmatter already carries
 * `entity_concepts` (written only by this extractor version). Rerun the same
 * command with `--reuse-copy` after an interruption; documents that failed
 * are retried. Projections are rebuilt once every document is processed.
 */
import { parseArgs } from "node:util";
import pg from "pg";
import { Postgres } from "../packages/postgres/src/index.js";
import {
  rebuildCommunityIndex,
  rebuildEntityGraph,
  rebuildManagedRelations,
} from "../packages/indexing/src/index.js";
import {
  RELATION_SCHEMA,
  groundedGraph,
  relationSystemPrompt,
  relationUserMessage,
} from "../apps/worker/src/relation-extraction.js";

const { values } = parseArgs({
  options: {
    server: { type: "string" },
    source: { type: "string" },
    copy: { type: "string" },
    "reuse-copy": { type: "boolean", default: false },
    "skip-extraction": { type: "boolean", default: false },
    endpoint: { type: "string", default: "http://127.0.0.1:11439" },
    model: { type: "string", default: "qwen2.5:7b-instruct" },
    api: { type: "string", default: "ollama" },
    concurrency: { type: "string", default: "1" },
    "request-timeout-ms": { type: "string", default: "600000" },
    limit: { type: "string" },
  },
});
const identifier = /^[a-z_][a-z0-9_]{0,62}$/u;
if (!values.server || !values.source || !values.copy)
  throw new Error("--server, --source and --copy are required");
if (!identifier.test(values.source) || !identifier.test(values.copy))
  throw new Error("database names must be lowercase identifiers");
if (values.source === values.copy)
  throw new Error("--copy must differ from --source");
if (values.api !== "ollama" && values.api !== "openai")
  throw new Error("--api must be ollama or openai");
const endpoint = new URL(values.endpoint!);
if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(endpoint.hostname))
  throw new Error("the model endpoint must be a loopback address");
const positiveInteger = (name: string, raw: string | undefined) => {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1)
    throw new Error(`--${name} must be a positive integer`);
  return value;
};
const concurrency = positiveInteger("concurrency", values.concurrency);
const requestTimeoutMs = positiveInteger(
  "request-timeout-ms",
  values["request-timeout-ms"],
);
const limit = values.limit ? positiveInteger("limit", values.limit) : Infinity;

const admin = new pg.Client({ connectionString: values.server });
await admin.connect();
try {
  const exists =
    (
      await admin.query("select 1 from pg_database where datname=$1", [
        values.copy,
      ])
    ).rowCount === 1;
  if (!values["reuse-copy"]) {
    if (exists)
      throw new Error(
        `database ${values.copy} exists; rerun with --reuse-copy to resume`,
      );
    await admin.query(
      `create database ${values.copy} template ${values.source}`,
    );
    console.log(`created ${values.copy} from ${values.source}`);
  } else if (!exists) {
    throw new Error(`--reuse-copy given but ${values.copy} does not exist`);
  }
} finally {
  await admin.end();
}
const copyUrl = new URL(values.server);
copyUrl.pathname = `/${values.copy}`;
const db = new Postgres(copyUrl.toString());

async function complete(title: string, text: string): Promise<unknown> {
  const messages = [
    { role: "system", content: relationSystemPrompt() },
    { role: "user", content: relationUserMessage(title, text) },
  ];
  const signal = AbortSignal.timeout(requestTimeoutMs);
  if (values.api === "openai") {
    const response = await fetch(new URL("/v1/chat/completions", endpoint), {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal,
      body: JSON.stringify({
        model: values.model,
        temperature: 0,
        messages,
        response_format: {
          type: "json_schema",
          json_schema: { name: "relations", schema: RELATION_SCHEMA },
        },
      }),
    });
    if (!response.ok) throw new Error(`MODEL_HTTP_${response.status}`);
    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return JSON.parse(body.choices?.[0]?.message?.content ?? "{}");
  }
  const response = await fetch(new URL("/api/chat", endpoint), {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal,
    body: JSON.stringify({
      model: values.model,
      stream: false,
      format: RELATION_SCHEMA,
      options: { temperature: 0, num_ctx: 8192 },
      messages,
    }),
  });
  if (!response.ok) throw new Error(`MODEL_HTTP_${response.status}`);
  const body = (await response.json()) as { message?: { content?: string } };
  return JSON.parse(body.message?.content ?? "{}");
}

interface PendingDocument {
  id: string;
  title: string;
  body_cache: string | null;
}

const totals = {
  documents: 0,
  skipped: 0,
  extracted: 0,
  relations: 0,
  concepts: 0,
  definitions: 0,
  failed: 0,
};

async function extractDocument(document: PendingDocument): Promise<void> {
  const text = String(document.body_cache ?? "").slice(0, 12_000);
  try {
    const graph = groundedGraph(await complete(document.title, text), text);
    const client = await db.pool.connect();
    try {
      await client.query("begin");
      await client.query(
        `update knowledge_documents
            set frontmatter = frontmatter || jsonb_build_object(
              'entity_relations',$2::jsonb,
              'entity_concepts',$3::jsonb,
              'entity_definitions',$4::jsonb)
          where id=$1`,
        [
          document.id,
          JSON.stringify(
            graph.relations.map(
              (r) => `${r.subject} | ${r.relation} | ${r.object}`,
            ),
          ),
          JSON.stringify(graph.concepts),
          JSON.stringify(
            graph.definitions.map((d) => `${d.term} | ${d.quote}`),
          ),
        ],
      );
      await client.query(
        `insert into entity_graph_bench_progress
           (document_id,status,model,relations,concepts,definitions,error)
         values ($1,'DONE',$2,$3,$4,$5,null)
         on conflict (document_id) do update
           set status='DONE',model=excluded.model,
               relations=excluded.relations,concepts=excluded.concepts,
               definitions=excluded.definitions,error=null,
               finished_at=now()`,
        [
          document.id,
          values.model,
          graph.relations.length,
          graph.concepts.length,
          graph.definitions.length,
        ],
      );
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    totals.extracted += 1;
    totals.relations += graph.relations.length;
    totals.concepts += graph.concepts.length;
    totals.definitions += graph.definitions.length;
  } catch (error) {
    totals.failed += 1;
    const message = String(error).slice(0, 200);
    await db.pool
      .query(
        `insert into entity_graph_bench_progress
           (document_id,status,model,error)
         values ($1,'FAILED',$2,$3)
         on conflict (document_id) do update
           set status='FAILED',model=excluded.model,error=excluded.error,
               finished_at=now()`,
        [document.id, values.model, message],
      )
      .catch(() => undefined);
    console.log(`FAILED ${document.id} ${message.slice(0, 120)}`);
  }
}

try {
  await db.pool.query(`
    create table if not exists entity_graph_bench_progress (
      document_id uuid primary key,
      status text not null check (status in ('DONE','FAILED')),
      model text not null,
      relations integer,
      concepts integer,
      definitions integer,
      error text,
      finished_at timestamptz not null default now()
    )`);
  const vaults = await db.pool.query<{ id: string; space_id: string }>(
    "select id,space_id from vaults where enabled order by id",
  );
  const pending: PendingDocument[] = [];
  for (const vault of vaults.rows) {
    const documents = await db.pool.query<PendingDocument & { done: boolean }>(
      `select d.id,d.title,d.body_cache,
              (coalesce(p.status,'')='DONE'
                or d.frontmatter ? 'entity_concepts') as done
         from knowledge_documents d
         left join entity_graph_bench_progress p on p.document_id=d.id
        where d.vault_id=$1 and d.path like 'managed/%'
          and d.lifecycle not in ('DELETED_TOMBSTONE','INVALID')
        order by d.path`,
      [vault.id],
    );
    for (const document of documents.rows) {
      totals.documents += 1;
      if (document.done) totals.skipped += 1;
      else if (pending.length < limit) pending.push(document);
    }
  }
  console.log(
    JSON.stringify({
      documents: totals.documents,
      alreadyExtracted: totals.skipped,
      toExtract: values["skip-extraction"] ? 0 : pending.length,
      concurrency,
      model: values.model,
    }),
  );

  if (!values["skip-extraction"] && pending.length > 0) {
    const started = Date.now();
    let next = 0;
    let finished = 0;
    let lastReport = 0;
    const report = (force: boolean) => {
      const now = Date.now();
      if (!force && now - lastReport < 15_000 && finished % 25 !== 0) return;
      lastReport = now;
      const minutes = (now - started) / 60_000;
      const rate = minutes > 0 ? finished / minutes : 0;
      const remaining = pending.length - finished;
      const eta = rate > 0 ? remaining / rate : Infinity;
      console.log(
        `[${new Date(now).toISOString()}] ${finished}/${pending.length} ` +
          `(+${totals.skipped} skipped of ${totals.documents}) ` +
          `${rate.toFixed(1)} docs/min, eta ${
            Number.isFinite(eta) ? `${eta.toFixed(0)} min` : "?"
          }, failed ${totals.failed}, ${totals.relations}r ${totals.concepts}c ${totals.definitions}d`,
      );
    };
    await Promise.all(
      Array.from(
        { length: Math.min(concurrency, pending.length) },
        async () => {
          while (next < pending.length) {
            const document = pending[next++]!;
            await extractDocument(document);
            finished += 1;
            report(false);
          }
        },
      ),
    );
    report(true);
  }

  const outstanding = Number(
    (
      await db.pool.query<{ count: string }>(
        `select count(*) count
           from knowledge_documents d
           join vaults v on v.id=d.vault_id and v.enabled
           left join entity_graph_bench_progress p on p.document_id=d.id
          where d.path like 'managed/%'
            and d.lifecycle not in ('DELETED_TOMBSTONE','INVALID')
            and not (coalesce(p.status,'')='DONE'
                     or d.frontmatter ? 'entity_concepts')`,
      )
    ).rows[0]?.count ?? 0,
  );
  if (outstanding > 0)
    console.log(
      `${outstanding} documents are not extracted yet (failed or beyond --limit); rerun with --reuse-copy to retry them`,
    );

  for (const vault of vaults.rows) {
    const relationEdges = await rebuildManagedRelations(
      db,
      vault.space_id,
      vault.id,
    );
    const revision = (
      await db.pool.query<{ graph_revision: string | null }>(
        "select graph_revision from vault_index_revisions where vault_id=$1",
        [vault.id],
      )
    ).rows[0]?.graph_revision;
    if (!revision) {
      console.log(`vault ${vault.id}: no graph revision, projections skipped`);
      continue;
    }
    await rebuildCommunityIndex(db, {
      spaceId: vault.space_id,
      vaultId: vault.id,
      graphRevision: revision,
      summaryCandidates: [],
    });
    const entityGraph = await rebuildEntityGraph(db, {
      spaceId: vault.space_id,
      vaultId: vault.id,
      graphRevision: revision,
    });
    console.log(
      JSON.stringify({ vault: vault.id, relationEdges, entityGraph }),
    );
  }
  console.log(JSON.stringify({ model: values.model, outstanding, ...totals }));
} finally {
  await db.close();
}
