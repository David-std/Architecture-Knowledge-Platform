/**
 * Measurement of overview answers (beta, S4.13) on a COPY of a benchmark
 * database that already holds an entity graph. Nothing here claims quality:
 * it records what each mode returns so that a grader can compare them.
 *
 *   tsx scripts/overview-measure.ts build --database-url URL --copy \
 *     --endpoint http://127.0.0.1:11500 --model relay-agent [--plan]
 *   tsx scripts/overview-measure.ts questions --database-url URL --copy \
 *     --out questions.jsonl [--whole 6] [--anchors 30] [--exclude keys.txt]
 *   tsx scripts/overview-measure.ts ask --database-url URL --copy \
 *     --questions questions.jsonl --out answers.jsonl \
 *     --endpoint http://127.0.0.1:11500 --model relay-agent [--plan]
 *
 * build   detects themes (no model) and writes the theme reports through
 *         the worker's own COMMUNITY_SUMMARY pass, one call at a time,
 *         printing progress. Rerun to resume: a report is keyed by the hash
 *         of what it was written from, so finished calls are never repeated.
 * questions writes overview questions from the entity graph alone (never
 *         from any question set): whole-collection questions and questions
 *         anchored on entities chosen deterministically by connectedness,
 *         each with the graph facts about its anchor as a reference.
 *         --exclude lists entity keys never to anchor on.
 * ask     asks every question in STANDARD and OVERVIEW mode through the
 *         in-process API and the normal ANSWER_WRITER path, and appends one
 *         JSONL record per question and mode. Rerun to resume.
 *
 * --plan makes no model call: build prints how many COMMUNITY_SUMMARY calls
 * the reports need and their size; ask prints the ANSWER_WRITER calls and
 * their size. Tokens are estimated as characters / 4.
 *
 * --protocol ollama (default; the agent model relay speaks it) posts to
 * /api/chat; --protocol openai posts to /chat/completions with the key in
 * the environment variable named by --api-key-env. Requests wait up to
 * --timeout-ms (default one hour) and run one at a time.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import {
  Postgres,
  grantVaultMembership,
} from "../packages/postgres/src/index.js";
import {
  readEntityThemes,
  readThemeMaterial,
  readThemeReportStates,
} from "../packages/postgres/src/entity-themes.js";
import {
  THEME_REPORT_LIMITS,
  themeContentHash,
  themeReportRequest,
} from "../packages/retrieval/src/entity-themes.js";
import {
  MAX_THEME_REPORTS_PER_VAULT,
  runThemeDetectionPass,
  runThemeReportPass,
} from "../apps/worker/src/theme-reports.js";
import type { JsonModel } from "../apps/worker/src/model-json.js";
import type { AnswerWriterProvider } from "../apps/api/src/answer-writer-ollama.js";

/** The answer route's Writer limits (apps/api/src/routes/answer.ts). */
const MAX_WRITER_PASSAGES = 16;
const WRITER_OUTPUT_TOKENS = 384;

const [command, ...rest] = process.argv.slice(2);
const { values } = parseArgs({
  args: rest,
  options: {
    "database-url": { type: "string" },
    copy: { type: "boolean", default: false },
    endpoint: { type: "string" },
    protocol: { type: "string", default: "ollama" },
    model: { type: "string" },
    "api-key-env": { type: "string" },
    "timeout-ms": { type: "string", default: "3600000" },
    plan: { type: "boolean", default: false },
    vault: { type: "string" },
    questions: { type: "string" },
    out: { type: "string" },
    whole: { type: "string", default: "6" },
    anchors: { type: "string", default: "30" },
    exclude: { type: "string" },
    modes: { type: "string", default: "STANDARD,OVERVIEW" },
  },
});

if (!["build", "questions", "ask"].includes(command ?? ""))
  throw new Error("usage: overview-measure.ts build|questions|ask ...");
if (!values["database-url"] || !values.copy)
  throw new Error(
    "--database-url is required, with --copy to confirm it names a disposable copy",
  );
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const tokens = (chars: number) => Math.ceil(chars / 4);
const timeoutMs = Number(values["timeout-ms"]);
const db = new Postgres(values["database-url"]);

function requireModel(): { endpoint: string; model: string } {
  if (!values.endpoint || !values.model)
    throw new Error("--endpoint and --model are required without --plan");
  return {
    endpoint: values.endpoint.replace(/\/+$/u, ""),
    model: values.model,
  };
}

/** One chat call: Ollama /api/chat or OpenAI-compatible /chat/completions. */
async function chat(body: {
  system: string;
  user: string;
  schema: Record<string, unknown>;
  maxTokens?: number | undefined;
}): Promise<{ content: string; promptTokens: number; outputTokens: number }> {
  const { endpoint, model } = requireModel();
  const signal = AbortSignal.timeout(timeoutMs);
  const messages = [
    { role: "system", content: body.system },
    { role: "user", content: body.user },
  ];
  if (values.protocol === "openai") {
    const key = process.env[values["api-key-env"] ?? ""];
    if (!key) throw new Error("--api-key-env must name a set variable");
    const response = await fetch(`${endpoint}/chat/completions`, {
      method: "POST",
      signal,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0,
        ...(body.maxTokens ? { max_tokens: body.maxTokens } : {}),
        response_format: {
          type: "json_schema",
          json_schema: { name: "answer", schema: body.schema },
        },
      }),
    });
    if (!response.ok) throw new Error(`MODEL_HTTP_${response.status}`);
    const json = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    return {
      content: json.choices?.[0]?.message?.content ?? "",
      promptTokens: json.usage?.prompt_tokens ?? 0,
      outputTokens: json.usage?.completion_tokens ?? 0,
    };
  }
  const response = await fetch(`${endpoint}/api/chat`, {
    method: "POST",
    signal,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model,
      stream: false,
      format: body.schema,
      options: { temperature: 0, seed: 7 },
      messages,
    }),
  });
  if (!response.ok) throw new Error(`MODEL_HTTP_${response.status}`);
  const json = (await response.json()) as {
    message?: { content?: string };
    prompt_eval_count?: number;
    eval_count?: number;
  };
  return {
    content: json.message?.content ?? "",
    promptTokens: json.prompt_eval_count ?? 0,
    outputTokens: json.eval_count ?? 0,
  };
}

async function vaultsWithGraph(): Promise<
  Array<{ id: string; space_id: string }>
> {
  const result = await db.pool.query<{ id: string; space_id: string }>(
    `select v.id,v.space_id from vaults v
       join knowledge_entity_graph_builds g on g.vault_id=v.id
      where v.enabled ${values.vault ? "and v.id=$1" : ""}
      order by v.id`,
    values.vault ? [values.vault] : [],
  );
  return result.rows;
}

/** Turns overview answers on and assigns the summary role, as an admin would. */
async function enableOverview(
  vaults: Array<{ id: string; space_id: string }>,
  model: string,
): Promise<void> {
  for (const vault of vaults) {
    await db.pool.query(
      `update vaults set retrieval_config=jsonb_set(
         coalesce(retrieval_config,'{}'::jsonb),'{settings}',
         coalesce(retrieval_config->'settings','{}'::jsonb) ||
           '{"overview":{"enabled":true}}'::jsonb)
        where id=$1`,
      [vault.id],
    );
    // The transport is this script's; the stored choice only selects the
    // space for the worker pass and names the model in the report rows.
    await db.pool.query(
      `insert into space_model_roles(space_id,role,provider_kind,model,model_digest,base_url)
       values($1,'COMMUNITY_SUMMARY','OLLAMA_LOCAL',$2,$3,'http://127.0.0.1:11434')
       on conflict (space_id,role) do update set model=excluded.model,
         model_digest=excluded.model_digest,updated_at=now()`,
      [vault.space_id, model, sha(`relay:${model}`)],
    );
  }
}

async function detectAll(): Promise<number> {
  let themes = 0;
  for (;;) {
    const pass = await runThemeDetectionPass(db, { batchSize: 5 });
    themes += pass.themes;
    if (pass.vaults === 0) return themes;
    console.log(JSON.stringify({ step: "detect", ...pass }));
  }
}

async function build(): Promise<void> {
  const vaults = await vaultsWithGraph();
  if (vaults.length === 0) throw new Error("no vault with an entity graph");
  const detected = await detectAll();
  const modelName = values.model ?? "plan-only";
  const writer = { model: modelName, modelDigest: sha(`relay:${modelName}`) };
  if (values.plan) {
    let calls = 0;
    let reused = 0;
    let tooSmall = 0;
    let inputChars = 0;
    let maxInput = 0;
    const levels = { BROAD: 0, SUB: 0 };
    for (const vault of vaults) {
      const themes = (await readEntityThemes(db, vault.id))
        .sort((a, b) =>
          a.level === b.level ? 0 : a.level === "BROAD" ? -1 : 1,
        )
        .slice(0, MAX_THEME_REPORTS_PER_VAULT);
      for (const theme of themes) {
        levels[theme.level] += 1;
        const material = await readThemeMaterial(
          db,
          { ...theme, vaultId: vault.id },
          THEME_REPORT_LIMITS,
        );
        if (material.passages.length < 2) {
          tooSmall += 1;
          continue;
        }
        const hash = themeContentHash(material, writer);
        if ((await readThemeReportStates(db, vault.id, [hash])).has(hash)) {
          reused += 1;
          continue;
        }
        const request = themeReportRequest(material);
        const chars =
          request.system.length +
          request.user.length +
          JSON.stringify(request.schema).length;
        calls += 1;
        inputChars += chars;
        maxInput = Math.max(maxInput, chars);
      }
    }
    const outputCeiling = tokens(
      THEME_REPORT_LIMITS.titleCharacters +
        THEME_REPORT_LIMITS.statements *
          (THEME_REPORT_LIMITS.statementCharacters + 40),
    );
    console.log(
      JSON.stringify(
        {
          plan: "COMMUNITY_SUMMARY",
          vaults: vaults.length,
          themesDetectedNow: detected,
          themesConsidered: levels,
          themeReports: calls + reused,
          modelCalls: calls,
          alreadyWritten: reused,
          skippedFewerThanTwoPassages: tooSmall,
          inputTokensEstimated: tokens(inputChars),
          inputTokensPerCallMeanEstimated: calls
            ? tokens(inputChars / calls)
            : 0,
          inputTokensPerCallMaxEstimated: tokens(maxInput),
          outputTokensPerCallCeiling: outputCeiling,
          outputTokensCeiling: outputCeiling * calls,
          note: "Tokens estimated as characters / 4; a failed call is retried at most twice more.",
        },
        null,
        2,
      ),
    );
    return;
  }
  requireModel();
  await enableOverview(vaults, modelName);
  const model: JsonModel = {
    identity: {
      providerKind: "OLLAMA_LOCAL",
      model: modelName,
      modelDigest: writer.modelDigest,
    },
    complete: async (system, user, schema) => {
      const started = Date.now();
      const reply = await chat({ system, user, schema });
      console.log(
        JSON.stringify({
          step: "report",
          ms: Date.now() - started,
          promptTokens: reply.promptTokens,
          outputTokens: reply.outputTokens,
        }),
      );
      return JSON.parse(reply.content);
    },
  };
  for (;;) {
    const summary = await runThemeReportPass(db, {
      workerId: `overview-measure:${process.pid}`,
      batchSize: 1,
      createModel: () => model,
    });
    const progress = await db.pool.query<{ status: string; n: number }>(
      `select coalesce(r.status,'PENDING') status,count(*)::int n
         from knowledge_entity_themes t
         left join knowledge_theme_reports r
           on r.vault_id=t.vault_id and r.content_hash=t.content_hash
        group by 1 order by 1`,
    );
    console.log(
      JSON.stringify({ step: "pass", ...summary, progress: progress.rows }),
    );
    if (summary.written + summary.empty + summary.failed === 0) return;
  }
}

interface Question {
  id: string;
  vaultId: string;
  spaceId: string;
  language: "en" | "es";
  question: string;
  kind: "WHOLE" | "ANCHORED";
  anchor?: string;
  /** Graph facts about the anchor, from the entity graph, for grading. */
  reference?: string[];
}

async function questions(): Promise<void> {
  if (!values.out) throw new Error("--out is required");
  const [vault] = await vaultsWithGraph();
  if (!vault) throw new Error("no vault with an entity graph");
  const exclude = new Set(
    values.exclude
      ? readFileSync(values.exclude, "utf8")
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .filter(Boolean)
      : [],
  );
  const whole = [
    "What topics does this collection cover?",
    "Give an overview of the main subjects in this collection.",
    "Which people, places and organizations come up most often in this collection, and how are they connected?",
    "Summarize the main themes of these documents.",
    "What kinds of events does this collection describe?",
    "Which subjects in this collection are connected to each other, and how?",
  ].slice(0, Number(values.whole));
  // Anchors: half the most connected entities, half a seeded sample of the
  // rest with at least five facts, at most one per broad theme.
  const graph = await db.pool.query<{
    entity_key: string;
    display_name: string;
    facts: number;
    theme_key: string | null;
  }>(
    `select e.entity_key,e.display_name,
            (select count(*) from knowledge_entity_facts f
              where f.subject_entity_id=e.id or f.object_entity_id=e.id)::int facts,
            (select t.theme_key from knowledge_entity_themes t
              where t.vault_id=e.vault_id and t.level='BROAD'
                and e.entity_key=any(t.entity_keys) limit 1) theme_key
       from knowledge_entities e
       join knowledge_entity_graph_builds g
         on g.vault_id=e.vault_id and g.graph_revision=e.graph_revision
      where e.vault_id=$1
      order by facts desc,e.entity_key`,
    [vault.id],
  );
  // A named entity (a capital letter, not only digits) makes an anchor; a
  // common noun or a bare number is no subject to give an overview of.
  const named = (name: string) =>
    /\p{Lu}/u.test(name) && !/^[\d\s.,-]+$/u.test(name);
  const usable = graph.rows.filter(
    (row) =>
      row.facts >= 5 && named(row.display_name) && !exclude.has(row.entity_key),
  );
  const wanted = Number(values.anchors);
  const themesUsed = new Set<string>();
  const anchors: typeof usable = [];
  const take = (row: (typeof usable)[number]) => {
    if (anchors.length >= wanted || anchors.includes(row)) return;
    if (row.theme_key && themesUsed.has(row.theme_key)) return;
    if (row.theme_key) themesUsed.add(row.theme_key);
    anchors.push(row);
  };
  for (const row of usable)
    if (anchors.length < Math.ceil(wanted / 2)) take(row);
  const rest = usable.filter((row) => !anchors.includes(row));
  for (let index = 0; anchors.length < wanted && rest.length; index += 1) {
    const pick =
      Number.parseInt(sha(`overview-anchor:${index}`).slice(0, 8), 16) %
      rest.length;
    take(rest.splice(pick, 1)[0]!);
  }
  const lines: Question[] = whole.map((question, index) => ({
    id: `whole-${index + 1}`,
    vaultId: vault.id,
    spaceId: vault.space_id,
    language: "en",
    question,
    kind: "WHOLE",
  }));
  for (const [index, anchor] of anchors.entries()) {
    const facts = await db.pool.query<{ statement: string }>(
      `select distinct f.statement from knowledge_entity_facts f
         join knowledge_entities e on e.id in (f.subject_entity_id,f.object_entity_id)
        where e.vault_id=$1 and e.entity_key=$2 order by 1 limit 40`,
      [vault.id, anchor.entity_key],
    );
    lines.push({
      id: `anchor-${index + 1}`,
      vaultId: vault.id,
      spaceId: vault.space_id,
      language: "en",
      question: `Give an overview of what this collection says about ${anchor.display_name} and what it is connected to.`,
      kind: "ANCHORED",
      anchor: anchor.entity_key,
      reference: facts.rows.map((row) => row.statement),
    });
  }
  writeFileSync(
    values.out,
    lines.map((line) => JSON.stringify(line)).join("\n") + "\n",
  );
  console.log(
    JSON.stringify({
      questions: lines.length,
      whole: whole.length,
      anchored: anchors.length,
    }),
  );
}

async function ask(): Promise<void> {
  if (!values.questions || !values.out)
    throw new Error("--questions and --out are required");
  const list = readFileSync(values.questions, "utf8")
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Question);
  const modes = values.modes.split(",") as Array<"STANDARD" | "OVERVIEW">;
  const done = new Set(
    existsSync(values.out)
      ? readFileSync(values.out, "utf8")
          .split(/\r?\n/u)
          .filter(Boolean)
          .map((line) => {
            const record = JSON.parse(line) as { id: string; mode: string };
            return `${record.id}:${record.mode}`;
          })
      : [],
  );
  // Planning boots no server: answering embeds the question, and a plan
  // must run no model at all. Sizes come from the answer route's limits
  // and this collection's passages.
  if (values.plan) {
    const sizes = await db.pool.query<{ mean: number; p90: number }>(
      `select avg(length(u.body))::float mean,
              percentile_cont(0.9) within group (order by length(u.body))::float p90
         from knowledge_units u
         join vault_index_revisions i
           on i.vault_id=u.vault_id and u.corpus_revision=i.lexical_revision
        where u.vault_id=any($1::uuid[])`,
      [[...new Set(list.map((q) => q.vaultId))]],
    );
    const mean = sizes.rows[0]?.mean ?? 0;
    const p90 = sizes.rows[0]?.p90 ?? 0;
    const questionChars =
      list.reduce((sum, q) => sum + q.question.length, 0) / (list.length || 1);
    // System prompt, guidance, schema and framing of one Writer request.
    const fixed = 3_000 + questionChars;
    const perMode = (passageChars: number, labelChars: number) =>
      fixed + MAX_WRITER_PASSAGES * (passageChars + labelChars);
    const describe = (calls: number, meanChars: number, p90Chars: number) => ({
      modelCalls: calls,
      inputTokensPerCallEstimated: tokens(meanChars),
      inputTokensPerCallP90Estimated: tokens(p90Chars),
      inputTokensEstimated: tokens(meanChars * calls),
      outputTokensCeiling: WRITER_OUTPUT_TOKENS * calls,
    });
    const asked = (mode: "STANDARD" | "OVERVIEW") =>
      modes.includes(mode)
        ? list.filter((q) => !done.has(`${q.id}:${mode}`)).length
        : 0;
    console.log(
      JSON.stringify(
        {
          plan: "ANSWER_WRITER",
          questions: list.length,
          STANDARD: {
            ...describe(
              asked("STANDARD"),
              perMode(mean, 120),
              perMode(p90, 120),
            ),
            upToOneRetryEach:
              "A STANDARD answer that abstains is retried once on its leading document.",
          },
          OVERVIEW: describe(
            asked("OVERVIEW"),
            perMode(mean, 500),
            perMode(p90, 500),
          ),
          basis:
            "Estimated, not measured: up to 16 passages of this collection's mean (and 90th percentile) passage length, labels of 120 (STANDARD) or up to 500 (OVERVIEW, the theme statement) characters, plus about 3,000 characters of fixed prompt; tokens = characters / 4; output is the route's 384-token ceiling. OVERVIEW questions answered unavailable make no call.",
        },
        null,
        2,
      ),
    );
    return;
  }
  const modelName = values.model ?? "plan-only";
  // Writer requests seen by this run: real calls, or measured but not sent.
  const seen: Array<{ chars: number; maxTokens: number }> = [];
  const writer: AnswerWriterProvider = {
    id: `overview-measure-${values.protocol}-writer`,
    model: modelName,
    modelDigestSha256: sha(`relay:${modelName}`),
    codeCommitSha: execFileSync("git", ["rev-parse", "HEAD"]).toString().trim(),
    generate: async (bytes) => {
      const request = JSON.parse(Buffer.from(bytes).toString("utf8")) as {
        messages: { role: string; content: string }[];
        format: Record<string, unknown>;
        options?: { num_predict?: number };
      };
      const system =
        request.messages.find((m) => m.role === "system")?.content ?? "";
      const user =
        request.messages.find((m) => m.role === "user")?.content ?? "";
      seen.push({
        chars:
          system.length + user.length + JSON.stringify(request.format).length,
        maxTokens: request.options?.num_predict ?? 384,
      });
      const reply = await chat({
        system,
        user,
        schema: request.format,
        maxTokens: request.options?.num_predict,
      });
      return new TextEncoder().encode(
        JSON.stringify({
          model: modelName,
          message: { role: "assistant", content: reply.content },
          done: true,
          done_reason: "stop",
          prompt_eval_count: reply.promptTokens,
          eval_count: reply.outputTokens,
        }),
      );
    },
  };
  requireModel();
  process.env.DATABASE_URL = values["database-url"];
  const { buildServer } = await import("../apps/api/src/server.js");
  const app = buildServer({ answerWriterProvider: writer });
  await app.ready();
  // A reader of the whole space, created once in the copy.
  const token = randomBytes(32).toString("hex");
  const userId = randomUUID();
  const spaces = [...new Set(list.map((q) => q.spaceId))];
  await db.pool.query(
    "insert into users(id,email,display_name) values($1,$2,'Overview measurement')",
    [userId, `overview-measure-${userId}@example.invalid`],
  );
  for (const spaceId of spaces)
    await db.pool.query(
      "insert into memberships(user_id,space_id,role,path_prefix) values($1,$2,'VIEWER',null)",
      [userId, spaceId],
    );
  for (const vaultId of [...new Set(list.map((q) => q.vaultId))])
    await grantVaultMembership(db, {
      userId,
      vaultId,
      role: "VIEWER",
      pathPrefix: null,
      permissions: ["knowledge:read"],
    });
  await db.pool.query(
    "insert into api_tokens(user_id,token_hash,label,scopes) values($1,$2,'overview-measure',$3::jsonb)",
    [
      userId,
      sha(token),
      JSON.stringify({
        spaces: spaces.map((spaceId) => ({
          spaceId,
          pathPrefix: null,
          permissions: ["knowledge:read"],
        })),
      }),
    ],
  );
  try {
    for (const question of list)
      for (const mode of modes) {
        if (done.has(`${question.id}:${mode}`)) continue;
        seen.length = 0;
        const started = Date.now();
        const response = await app.inject({
          method: "POST",
          url: "/v1/answer",
          headers: { authorization: `Bearer ${token}` },
          payload: {
            spaceId: question.spaceId,
            vaultId: question.vaultId,
            query: question.question,
            language: question.language,
            minimumTrust: "UNVERIFIED",
            mode,
          },
        });
        const body = response.json() as Record<string, unknown> & {
          status?: string;
          claims?: {
            text: string;
            citation: {
              documentId: string;
              path: string;
              startUtf16: number;
              endUtf16: number;
            };
          }[];
          timings?: { writerCalls: number };
        };
        appendFileSync(
          values.out,
          JSON.stringify({
            id: question.id,
            kind: question.kind,
            mode,
            question: question.question,
            status: body.status ?? `HTTP_${response.statusCode}`,
            reason: body.reason ?? null,
            answer: body.answer ?? null,
            claims: (body.claims ?? []).map((claim) => ({
              text: claim.text,
              documentId: claim.citation.documentId,
              path: claim.citation.path,
              startUtf16: claim.citation.startUtf16,
              endUtf16: claim.citation.endUtf16,
            })),
            overview: body.overview ?? null,
            modelCalls: body.timings?.writerCalls ?? seen.length,
            latencyMs: Date.now() - started,
            recordedAt: new Date().toISOString(),
          }) + "\n",
        );
        console.log(
          JSON.stringify({
            step: "asked",
            id: question.id,
            mode,
            status: body.status,
          }),
        );
      }
  } finally {
    await db.pool.query("delete from api_tokens where user_id=$1", [userId]);
    await app.close();
  }
}

try {
  if (command === "build") await build();
  else if (command === "questions") await questions();
  else await ask();
} finally {
  await db.close();
}
