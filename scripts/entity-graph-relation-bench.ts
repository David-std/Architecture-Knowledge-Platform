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
 *     [--api ollama|openai] [--limit N]
 *
 * `--copy` is created from `--source` as a template (the source must have no
 * open connections) unless `--reuse-copy` is given.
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
    endpoint: { type: "string", default: "http://127.0.0.1:11439" },
    model: { type: "string", default: "qwen2.5:7b-instruct" },
    api: { type: "string", default: "ollama" },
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
const endpoint = new URL(values.endpoint!);
if (!["127.0.0.1", "localhost", "::1"].includes(endpoint.hostname))
  throw new Error("the model endpoint must be a loopback address");
const limit = values.limit ? Number(values.limit) : Infinity;

if (!values["reuse-copy"]) {
  const admin = new pg.Client({ connectionString: values.server });
  await admin.connect();
  try {
    await admin.query(
      `create database ${values.copy} template ${values.source}`,
    );
  } finally {
    await admin.end();
  }
}
const copyUrl = new URL(values.server);
copyUrl.pathname = `/${values.copy}`;
const db = new Postgres(copyUrl.toString());

async function complete(title: string, text: string): Promise<unknown> {
  const messages = [
    { role: "system", content: relationSystemPrompt() },
    { role: "user", content: relationUserMessage(title, text) },
  ];
  if (values.api === "openai") {
    const response = await fetch(new URL("/v1/chat/completions", endpoint), {
      method: "POST",
      headers: { "content-type": "application/json" },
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
    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return JSON.parse(body.choices?.[0]?.message?.content ?? "{}");
  }
  const response = await fetch(new URL("/api/chat", endpoint), {
    method: "POST",
    body: JSON.stringify({
      model: values.model,
      stream: false,
      format: RELATION_SCHEMA,
      options: { temperature: 0, num_ctx: 8192 },
      messages,
    }),
  });
  const body = (await response.json()) as { message?: { content?: string } };
  return JSON.parse(body.message?.content ?? "{}");
}

try {
  const vaults = await db.pool.query<{ id: string; space_id: string }>(
    "select id,space_id from vaults where enabled order by id",
  );
  const totals = {
    documents: 0,
    relations: 0,
    concepts: 0,
    definitions: 0,
    failed: 0,
  };
  for (const vault of vaults.rows) {
    const documents = await db.pool.query<{
      id: string;
      title: string;
      body_cache: string | null;
    }>(
      `select id,title,body_cache from knowledge_documents
        where vault_id=$1 and path like 'managed/%'
          and lifecycle not in ('DELETED_TOMBSTONE','INVALID')
        order by path`,
      [vault.id],
    );
    for (const document of documents.rows) {
      if (totals.documents >= limit) break;
      totals.documents += 1;
      const text = String(document.body_cache ?? "").slice(0, 12_000);
      try {
        const graph = groundedGraph(await complete(document.title, text), text);
        await db.pool.query(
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
        totals.relations += graph.relations.length;
        totals.concepts += graph.concepts.length;
        totals.definitions += graph.definitions.length;
        console.log(
          `${totals.documents} ${graph.relations.length}r ${graph.concepts.length}c ${graph.definitions.length}d`,
        );
      } catch (error) {
        totals.failed += 1;
        console.log(
          `${totals.documents} FAILED ${String(error).slice(0, 120)}`,
        );
      }
    }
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
  console.log(JSON.stringify({ model: values.model, ...totals }));
} finally {
  await db.close();
}
