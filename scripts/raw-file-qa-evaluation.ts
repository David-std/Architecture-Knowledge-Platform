/**
 * Ask a question pack against an index that is already ingested.
 *
 * `multimodal-ingestion-benchmark.ts --ingest-only` extracts, reviews and
 * indexes a pack once; this script measures Search and Answer on it as often
 * as needed. The Writer is either a local Ollama model (`--writer-model`) or
 * a file of recorded completions: requests without a recorded completion are
 * written to `pending.jsonl`, so any model can answer the exact product
 * prompts offline and a second run scores them.
 *
 *   DATABASE_URL=... tsx scripts/raw-file-qa-evaluation.ts \
 *     --ingested DIR/ingested.json --out DIR/arm [--rerank] \
 *     [--writer-model qwen2.5:7b-instruct [--ollama URL] | --completions FILE.jsonl]
 *     [--settings '{"hybrid":{"adaptiveAlpha":true}}'] [--intent CONCEPTUAL]
 *
 * `--settings` replaces the knowledge base's retrieval settings for the run
 * and restores the previous ones afterwards. `--intent` sends an explicit
 * intent to Search, bypassing the query router; Answer does not take an
 * intent, so that run asks Search only and reports no Answer metrics.
 *
 * Retrieval settings come from the usual AKP_* environment variables.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AnswerWriterProvider } from "../apps/api/src/answer-writer-ollama.js";
import { Postgres } from "../packages/postgres/src/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const DEFAULT_SPACE = "00000000-0000-0000-0000-000000000003";
const DEFAULT_ADMIN = "00000000-0000-0000-0000-000000000002";

interface Question {
  id: string;
  class: string;
  language?: "es" | "en";
  question: string;
  gold: string | null;
  expected: string[];
  forbidden?: string[];
  reference?: string;
  evidence?: string;
  page?: number;
}
interface Completion {
  statements: { text: string; citationId: string }[];
  abstained: boolean;
}

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  return value && !value.startsWith("--") ? value : "true";
}
const sha = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");
const normalize = (value: string) =>
  value.normalize("NFC").toLowerCase().replace(/\s+/g, " ");
const containsAll = (text: string, needles: readonly string[]) =>
  needles.every((needle) => normalize(text).includes(normalize(needle)));

/** Replays recorded completions; records the exact prompt when there is none. */
class RecordedWriter implements AnswerWriterProvider {
  readonly id = "recorded-completions";
  readonly model = "recorded-completions";
  readonly modelDigestSha256 = sha("recorded-completions");
  readonly pending = new Map<string, { system: string; user: string }>();
  /** Every Writer request in order, recorded or not. */
  readonly requests: { key: string; system: string; user: string }[] = [];
  constructor(
    readonly codeCommitSha: string,
    private readonly completions: ReadonlyMap<string, Completion>,
  ) {}
  async generate(requestBytes: Uint8Array): Promise<Uint8Array> {
    const request = JSON.parse(new TextDecoder().decode(requestBytes)) as {
      messages: { role: string; content: string }[];
    };
    const [system, user] = request.messages.map((message) => message.content);
    const key = sha(`${system}\0${user}`).slice(0, 16);
    this.requests.push({ key, system: system!, user: user! });
    const completion = this.completions.get(key);
    if (!completion) this.pending.set(key, { system: system!, user: user! });
    return new TextEncoder().encode(
      JSON.stringify({
        message: {
          role: "assistant",
          content: JSON.stringify(
            completion
              ? {
                  statements: completion.statements,
                  abstained: completion.abstained,
                }
              : { statements: [], abstained: true },
          ),
        },
        done: true,
        done_reason: "stop",
        prompt_eval_count: 1,
        eval_count: 1,
      }),
    );
  }
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL ?? "";
  if (!/(test|e2e|ci|bench)/i.test(new URL(databaseUrl).pathname))
    throw new Error("DATABASE_URL must name a disposable database");
  const ingested = JSON.parse(
    readFileSync(path.resolve(option("ingested")!), "utf8"),
  ) as {
    pack: string;
    vaultId: string;
    documents: { id: string; documentId: string | null }[];
  };
  const pack = JSON.parse(
    readFileSync(path.join(ROOT, ingested.pack), "utf8"),
  ) as { language: "es" | "en"; questions: Question[] };
  const outDir = path.resolve(option("out")!);
  mkdirSync(outDir, { recursive: true });

  const completions = new Map<string, Completion>();
  const completionsPath = option("completions");
  if (completionsPath && existsSync(completionsPath))
    for (const line of readFileSync(completionsPath, "utf8").split(/\r?\n/))
      if (line.trim()) {
        const row = JSON.parse(line) as Completion & { key: string };
        completions.set(row.key, row);
      }

  Object.assign(process.env, {
    NODE_ENV: "test",
    AKP_VECTOR_ENABLED: "true",
    AKP_EMBEDDING_PROVIDER: "local-multilingual-e5",
    AKP_LOCAL_FILES_ONLY: "1",
    AKP_BGE_RERANK_ENABLED: option("rerank") === "true" ? "true" : "false",
    AKP_ANSWER_ENABLED: "true",
    AKP_BUILD_COMMIT_SHA: process.env.AKP_BUILD_COMMIT_SHA ?? "0".repeat(40),
  });
  const writer = new RecordedWriter(
    process.env.AKP_BUILD_COMMIT_SHA!,
    completions,
  );
  const writerModel = option("writer-model");
  if (writerModel) {
    const ollama = option("ollama") ?? "http://127.0.0.1:11439";
    const tags = (await (await fetch(`${ollama}/api/tags`)).json()) as {
      models: { name: string; digest: string }[];
    };
    const model = tags.models.find((item) => item.name === writerModel);
    if (!model) throw new Error(`writer ${writerModel} not on ${ollama}`);
    Object.assign(process.env, {
      AKP_ANSWER_WRITER_PROVIDER: "ollama",
      AKP_ANSWER_WRITER_MODEL: writerModel,
      AKP_ANSWER_WRITER_DIGEST: model.digest,
      AKP_ANSWER_WRITER_BASE_URL: ollama,
      AKP_ANSWER_WRITER_TIMEOUT_MS: "180000",
    });
  }
  const db = new Postgres(databaseUrl);
  const token = randomBytes(32).toString("hex");
  await db.pool.query(
    "insert into api_tokens(user_id,token_hash,label,scopes) values($1,$2,$3,$4::jsonb)",
    [
      DEFAULT_ADMIN,
      sha(token),
      "raw file qa evaluation",
      JSON.stringify({
        spaces: [
          {
            spaceId: DEFAULT_SPACE,
            pathPrefix: null,
            permissions: ["knowledge:read", "source:read"],
          },
        ],
      }),
    ],
  );
  const { buildServer } = await import("../apps/api/src/server.js");
  const app = buildServer(writerModel ? {} : { answerWriterProvider: writer });
  await app.ready();
  const post = async (url: string, payload: object) => {
    const response = await app.inject({
      method: "POST",
      url,
      headers: { authorization: `Bearer ${token}` },
      payload,
    });
    return { status: response.statusCode, body: response.json() };
  };

  const previousSettings = (
    await db.pool.query<{ settings: unknown }>(
      "select retrieval_config->'settings' settings from vaults where id=$1",
      [ingested.vaultId],
    )
  ).rows[0]?.settings;
  const settingsOption = option("settings");
  const writeSettings = (value: unknown) =>
    db.pool.query(
      `update vaults
          set retrieval_config=jsonb_set(coalesce(retrieval_config,'{}'::jsonb),
                                         '{settings}',$2::jsonb)
        where id=$1`,
      [ingested.vaultId, JSON.stringify(value ?? {})],
    );
  if (settingsOption) await writeSettings(JSON.parse(settingsOption));
  const intent = option("intent");

  const rows = (
    await db.pool.query<{ id: string; body_cache: string; path: string }>(
      "select id, body_cache, path from knowledge_documents where vault_id=$1",
      [ingested.vaultId],
    )
  ).rows;
  const bodies = new Map(rows.map((row) => [row.id, row.body_cache]));
  const paths = new Map(rows.map((row) => [row.id, row.path]));
  const documentId = new Map(
    ingested.documents.map((item) => [item.id, item.documentId]),
  );
  const results = [];
  // Every Writer prompt with its question, so context sizes can be measured
  // with a real tokenizer afterwards.
  const writerPrompts: {
    questionId: string;
    attempt: number;
    key: string;
    system: string;
    user: string;
  }[] = [];
  for (const question of pack.questions) {
    const goldId = question.gold ? documentId.get(question.gold) : null;
    const scope = {
      spaceId: DEFAULT_SPACE,
      vaultId: ingested.vaultId,
      query: question.question,
    };
    const search = await post("/v1/search", {
      ...scope,
      limit: 20,
      ...(intent ? { intent } : {}),
    });
    const hits = (search.body.hits ?? []) as { documentId: string }[];
    const ranked = [
      ...new Set(
        [...hits, ...(search.body.exploratoryHits ?? [])].map(
          (hit: { documentId: string }) => hit.documentId,
        ),
      ),
    ];
    const before = new Set(writer.pending.keys());
    const firstRequest = writer.requests.length;
    const answer = intent
      ? { status: 0, body: {} as Record<string, any> }
      : await post("/v1/answer", {
          ...scope,
          language: question.language ?? pack.language,
        });
    const pending = [...writer.pending.keys()].filter((k) => !before.has(k));
    if (process.env.AKP_EVAL_DEBUG)
      console.error(JSON.stringify(answer.body.claims));
    const text: string = answer.body.answer ?? "";
    const abstained = answer.body.status !== "ANSWERED";
    const claims = (answer.body.claims ?? []) as {
      text: string;
      citation: {
        documentId: string;
        startUtf16: number;
        endUtf16: number;
        sourceLocation?: { page?: number };
      };
    }[];
    const rank = goldId ? ranked.indexOf(goldId) + 1 : 0;
    console.error(
      `${question.id.padEnd(12)} ${question.class.padEnd(20)} rank=${rank || "-"} ${answer.status} ${answer.body.status ?? answer.body.code}`,
    );
    writer.requests
      .slice(firstRequest)
      .forEach((request, attempt) =>
        writerPrompts.push({ questionId: question.id, attempt, ...request }),
      );
    results.push({
      id: question.id,
      class: question.class,
      question: question.question,
      reference: question.reference ?? null,
      searchStatus: search.status,
      intent: search.body.intent ?? null,
      fusion: search.body.fusion ?? null,
      answerable: question.gold !== null,
      topHits: [...hits, ...(search.body.exploratoryHits ?? [])]
        .slice(0, 8)
        .map(
          (hit: {
            documentId: string;
            unitId?: string;
            excerpt?: string;
            score?: number;
          }) => ({
            gold: hit.documentId === goldId,
            unitId: hit.unitId ?? null,
            score: hit.score ?? null,
            excerpt: (hit.excerpt ?? "").slice(0, 120),
          }),
        ),
      rank: rank || null,
      admitted: !!goldId && hits.some((hit) => hit.documentId === goldId),
      // The Writer prompts name each section's source path. The first prompt
      // is the full context; a later one is the focused retry.
      contextHasGold: writerModel
        ? (answer.body.evidence ?? []).some(
            (item: { documentId: string }) => item.documentId === goldId,
          )
        : !!goldId &&
          writer.requests
            .slice(firstRequest)
            .some((request) => request.user.includes(paths.get(goldId)!)),
      firstContextHasGold:
        !!goldId &&
        !!writer.requests[firstRequest]?.user.includes(paths.get(goldId)!),
      httpStatus: answer.status,
      answerStatus: answer.body.status ?? answer.body.code,
      reason: answer.body.reason,
      abstained,
      text,
      correct: question.gold
        ? !abstained && containsAll(text, question.expected)
        : abstained,
      forbidden: (question.forbidden ?? []).filter((value) =>
        normalize(text).includes(normalize(value)),
      ),
      citedGold: claims.some((claim) => claim.citation.documentId === goldId),
      expectedPage: question.page ?? null,
      citedPages: claims.flatMap((claim) =>
        claim.citation.documentId === goldId
          ? [claim.citation.sourceLocation?.page ?? null]
          : [],
      ),
      claims: claims.map((claim) => ({
        text: claim.text,
        documentId: claim.citation.documentId,
        page: claim.citation.sourceLocation?.page ?? null,
        citedText: (bodies.get(claim.citation.documentId) ?? "").slice(
          claim.citation.startUtf16,
          claim.citation.endUtf16,
        ),
      })),
      pending,
    });
  }

  const answerable = results.filter((item) => item.answerable);
  const share = (items: typeof results, test: (item: any) => boolean) =>
    `${items.filter(test).length}/${items.length}`;
  const paged = answerable.filter(
    (item) => item.expectedPage && item.citedGold,
  );
  const summary = {
    recallAt1: share(answerable, (item) => item.rank === 1),
    recallAt10: share(answerable, (item) => item.rank && item.rank <= 10),
    admitted: share(answerable, (item) => item.admitted),
    goldInContext: share(answerable, (item) => item.contextHasGold),
    goldInFirstContext: share(answerable, (item) => item.firstContextHasGold),
    correct: share(answerable, (item) => item.correct),
    wrongAnswers: share(answerable, (item) => !item.abstained && !item.correct),
    falseAbstentions: share(answerable, (item) => item.abstained),
    unanswerableAnswered: share(
      results.filter((item) => !item.answerable),
      (item) => !item.abstained,
    ),
    citedPageCorrect: share(paged, (item) =>
      item.citedPages.includes(item.expectedPage),
    ),
    httpErrors: intent
      ? 0
      : results.filter((item) => item.httpStatus !== 200).length,
    pendingPrompts: writer.pending.size,
  };
  writeFileSync(
    path.join(outDir, "writer-prompts.jsonl"),
    writerPrompts.map((prompt) => `${JSON.stringify(prompt)}\n`).join(""),
  );
  writeFileSync(
    path.join(outDir, "results.json"),
    `${JSON.stringify({ pack: ingested.pack, summary, results }, null, 2)}\n`,
  );
  writeFileSync(
    path.join(outDir, "pending.jsonl"),
    [...writer.pending]
      .map(([key, prompt]) => `${JSON.stringify({ key, ...prompt })}\n`)
      .join(""),
  );
  console.log(JSON.stringify(summary, null, 2));
  if (settingsOption) await writeSettings(previousSettings);
  await app.close();
  await db.close();
}

await main();
