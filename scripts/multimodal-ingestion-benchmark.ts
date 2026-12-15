/**
 * Raw-file RAG benchmark (docs/architecture/rag-capability-review.md, Part 4).
 *
 * Generates the files of evals/generic/multimodal-ingestion/pack.json, then
 * runs them through the product exactly as an operator would: ingest each file
 * through the API, let the worker extract it with the configured extractor,
 * approve the review, let the worker publish and index it, and ask the pack's
 * questions through Search and, optionally, Answer. Every stage is scored on
 * its own, so a failure is attributed to extraction, indexing, retrieval,
 * admission or the Writer rather than to "the RAG".
 *
 * Requires a migrated disposable database (DATABASE_URL whose name contains
 * test, e2e, ci or bench, used by nothing else), the extractor and the raw
 * object store (`docker compose up -d minio extractor`), Python with the
 * generator's libraries, and for --vector (E5) or --rerank (BGE) the model in the
 * local model cache (AKP_MODEL_CACHE_DIR, else the platform default). Image
 * descriptions run when the extractor has AKP_VISION_ENDPOINT configured.
 *
 *   tsx scripts/multimodal-ingestion-benchmark.ts --out reports/local/multimodal \
 *     [--vector] [--rerank] [--relations MODEL] [--answer --writer-model qwen2.5:7b-instruct --ollama URL]
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { FastifyInstance } from "fastify";
import {
  Postgres,
  hashPassword,
  setLocalAccountPassword,
  grantVaultMembership,
  registerVault,
  saveModelRole,
} from "../packages/postgres/src/index.js";

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(import.meta.dirname, "..");
const PACK_PATH = path.resolve(
  option("pack") ??
    path.join(ROOT, "evals", "generic", "multimodal-ingestion", "pack.json"),
);
const DEFAULT_SPACE = "00000000-0000-0000-0000-000000000003";
const DEFAULT_ADMIN = "00000000-0000-0000-0000-000000000002";
const PERMISSIONS = [
  "knowledge:read",
  "source:read",
  "source:write",
  "knowledge:propose",
  "knowledge:review",
  "eval:run",
  "admin",
];
const MEDIA_TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pptx":
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".html": "text/html",
  ".png": "image/png",
  ".md": "text/markdown",
};

interface PackDocument {
  id: string;
  file: string;
  format: string;
  title: string;
  /** Document language when it differs from the pack's. */
  language?: string;
}
interface PackQuestion {
  id: string;
  class: string;
  question: string;
  gold: string | null;
  /** Further documents a relation question needs besides `gold`. */
  related?: string[];
  expected: string[];
  forbidden?: string[];
  page?: number;
  slide?: number;
}
interface Pack {
  /** ISO 639-1 language of the fixture documents. */
  language: string;
  documents: PackDocument[];
  questions: PackQuestion[];
}
interface DocumentOutcome {
  id: string;
  format: string;
  jobState: string;
  jobError: string | null;
  extractedCharacters: number;
  expectedFactsFound: number;
  expectedFactsTotal: number;
  documentId: string | null;
  lifecycle: string | null;
  units: number;
  embeddedUnits: number;
}
interface QuestionOutcome {
  id: string;
  class: string;
  gold: string | null;
  candidateRank: number | null;
  admittedRank: number | null;
  /** Share of the gold and related documents among the candidates. */
  documentCoverage: number | null;
  retrievalOutcome: string;
  goldPage: number | null;
  expectedPage: number | null;
  answer?: {
    status: number;
    answerStatus: string | null;
    reason?: string;
    contextHasGold: boolean;
    /** Share of the gold and related documents the Writer saw. */
    contextCoverage: number | null;
    contextPages: number[];
    abstained: boolean;
    text: string;
    correct: boolean;
    forbiddenStated: boolean;
    citedGold: boolean;
    citedPages: number[];
  };
}

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  return value && !value.startsWith("--") ? value : "true";
}

const normalize = (value: string) =>
  value.normalize("NFC").toLowerCase().replace(/\s+/g, " ");
const containsAll = (text: string, needles: readonly string[]) =>
  needles.every((needle) => normalize(text).includes(normalize(needle)));

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL ?? "";
  if (!/(test|e2e|ci|bench)/i.test(new URL(databaseUrl).pathname))
    throw new Error(
      "DATABASE_URL must name a disposable test or bench database",
    );
  const outDir = path.resolve(option("out") ?? "reports/local/multimodal");
  const vector = option("vector") === "true";
  const answer = option("answer") === "true";
  // Cross-encoder reranking of fused candidates (local BGE, off by default).
  const rerank = option("rerank") === "true";
  const ollama = option("ollama") ?? "http://127.0.0.1:11439";
  // Model that proposes entity relations into the drafts; off when absent.
  const relations = option("relations");
  if (relations === "true") throw new Error("--relations needs a model name");
  const writerModel = option("writer-model") ?? "qwen2.5:7b-instruct";
  mkdirSync(outDir, { recursive: true });

  const pack = JSON.parse(readFileSync(PACK_PATH, "utf8")) as Pack;
  const workRoot = mkdtempSync(path.join(tmpdir(), "akp-multimodal-"));
  // --files DIR ingests files that already exist (named by each pack
  // document's `file`) instead of generating them from the pack.
  const existingFiles = option("files");
  const filesDir = existingFiles
    ? path.resolve(existingFiles)
    : path.join(workRoot, "files");
  const managedRepo = path.join(workRoot, "managed");
  if (!existingFiles)
    execFileSync(
      process.env.AKP_PYTHON ?? "python",
      [
        path.join(
          ROOT,
          "scripts",
          "evaluation",
          "generate-multimodal-ingestion-fixtures.py",
        ),
        "--pack",
        PACK_PATH,
        "--out",
        filesDir,
      ],
      { stdio: "inherit" },
    );
  const fileManifest = existingFiles
    ? {
        packSha256: "",
        files: pack.documents.map((document) => ({
          id: document.id,
          sha256: createHash("sha256")
            .update(readFileSync(path.join(filesDir, document.file)))
            .digest("hex"),
        })),
      }
    : (JSON.parse(
        readFileSync(path.join(filesDir, "manifest.json"), "utf8"),
      ) as { packSha256: string; files: { id: string; sha256: string }[] });

  const eventConsumer = `multimodal-${randomUUID()}`;
  const token = randomBytes(32).toString("hex");
  const headers = { authorization: `Bearer ${token}` };
  Object.assign(process.env, {
    NODE_ENV: "test",
    AKP_MANAGED_REPO: managedRepo,
    AKP_INGEST_ROOTS: filesDir,
    AKP_EVENT_CONSUMER: eventConsumer,
    AKP_VECTOR_ENABLED: vector ? "true" : "false",
    AKP_BGE_RERANK_ENABLED: rerank ? "true" : "false",
    ...(vector
      ? {
          AKP_EMBEDDING_PROVIDER: "local-multilingual-e5",
          AKP_LOCAL_FILES_ONLY: "1",
        }
      : {}),
    AKP_BUILD_COMMIT_SHA: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: ROOT,
      encoding: "utf8",
    }).trim(),
  });
  if (answer) {
    const tags = (await (await fetch(`${ollama}/api/tags`)).json()) as {
      models: { name: string; digest: string }[];
    };
    const writer = tags.models.find((model) => model.name === writerModel);
    if (!writer) throw new Error(`writer ${writerModel} not on ${ollama}`);
    Object.assign(process.env, {
      AKP_ANSWER_ENABLED: "true",
      AKP_ANSWER_WRITER_PROVIDER: "ollama",
      AKP_ANSWER_WRITER_MODEL: writerModel,
      AKP_ANSWER_WRITER_DIGEST: writer.digest,
      AKP_ANSWER_WRITER_BASE_URL: ollama,
      AKP_ANSWER_WRITER_TIMEOUT_MS: "180000",
    });
  }

  const db = new Postgres(databaseUrl);
  const vault = await registerVault(
    db,
    {
      vaultKey: `multimodal-${randomUUID().slice(0, 8)}`,
      name: "Multimodal ingestion benchmark",
      spaceId: DEFAULT_SPACE,
      gitRepository: null,
      defaultBranch: "main",
      localPath: path.join(workRoot, "canonical"),
      contentRoots: ["."],
      sourceRoots: [filesDir],
      schemaProfile: {},
      evalPack: {
        name: "generic",
        version: "1",
        enabled: true,
        criticalCases: [],
      },
      retrievalConfig: {},
      permissions: {},
      visibility: "PRIVATE",
      enabled: true,
    },
    { ownerUserId: DEFAULT_ADMIN },
  );
  const vaultId = vault.id;
  await db.pool.query(
    "update vaults set enabled=true,current_revision='fixture:initial' where id=$1",
    [vaultId],
  );
  await grantVaultMembership(db, {
    userId: DEFAULT_ADMIN,
    vaultId,
    role: "ADMIN",
    permissions: PERMISSIONS,
  });
  await db.pool.query(
    `insert into api_tokens(user_id,token_hash,label,scopes) values($1,$2,$3,$4::jsonb)`,
    [
      DEFAULT_ADMIN,
      createHash("sha256").update(token).digest("hex"),
      "multimodal benchmark",
      JSON.stringify({
        spaces: [
          {
            spaceId: DEFAULT_SPACE,
            pathPrefix: null,
            permissions: PERMISSIONS,
          },
        ],
      }),
    ],
  );
  // Events written before this run belong to other consumers' history.
  await db.pool.query(
    `insert into event_consumers(consumer_name,enabled,max_attempts,lease_seconds)
     values($1,true,8,120) on conflict(consumer_name) do nothing`,
    [eventConsumer],
  );
  await db.pool.query(
    `insert into event_deliveries(event_id,consumer_name,status,completed_at)
     select event_id,$1,'SUCCEEDED',now() from event_outbox
     on conflict(event_id,consumer_name) do nothing`,
    [eventConsumer],
  );

  // The role is stored per space, so each arm sets or clears it explicitly.
  if (relations) {
    const tags = (await (await fetch(`${ollama}/api/tags`)).json()) as {
      models: { name: string; digest: string }[];
    };
    const extractor = tags.models.find((model) => model.name === relations);
    if (!extractor) throw new Error(`extractor ${relations} not on ${ollama}`);
    await saveModelRole(
      db,
      DEFAULT_SPACE,
      "RELATION_EXTRACTOR",
      {
        providerKind: "OLLAMA_LOCAL",
        model: relations,
        modelDigest: extractor.digest,
        baseUrl: ollama,
        timeoutMs: 180_000,
      },
      DEFAULT_ADMIN,
    );
  } else {
    await saveModelRole(
      db,
      DEFAULT_SPACE,
      "RELATION_EXTRACTOR",
      null,
      DEFAULT_ADMIN,
    );
  }

  const { buildServer } = await import("../apps/api/src/server.js");
  const app: FastifyInstance = buildServer({});
  await app.ready();
  // Submitting sources is a governance action that a person's API token may
  // not run, and a token cannot open a Web session. Act as the seeded local
  // administrator signed in with a password, as the console does: the
  // password is set the way `akp-operator user set-password` sets it.
  const adminPassword = randomBytes(24).toString("base64url");
  const admin = await db.pool.query<{ email: string }>(
    "select email from users where id=$1",
    [DEFAULT_ADMIN],
  );
  await setLocalAccountPassword(db, {
    email: String(admin.rows[0]?.email),
    passwordHash: await hashPassword(adminPassword),
  });
  const login = await app.inject({
    method: "POST",
    url: "/v1/auth/sign-in/password",
    payload: { email: admin.rows[0]?.email, password: adminPassword },
  });
  if (login.statusCode !== 201)
    throw new Error(`web session not opened: ${login.statusCode}`);
  const sessionToken = ([] as string[])
    .concat(login.headers["set-cookie"] ?? [])
    .map((value) => /^akp_session=([^;]+)/u.exec(value)?.[1])
    .find(Boolean);
  const sessionHeaders = {
    authorization: `Bearer ${decodeURIComponent(String(sessionToken))}`,
    "x-csrf-token": String(
      (safeJson(login.body) as { csrfToken?: string }).csrfToken,
    ),
  };
  const call = async (
    method: "GET" | "POST",
    url: string,
    payload?: unknown,
  ) => {
    const response = await app.inject({
      method,
      url,
      headers: sessionHeaders,
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    return { status: response.statusCode, body: safeJson(response.body) };
  };

  const drain = async (label: string) => {
    const started = performance.now();
    const tsx = path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
    const run = await execFileAsync(
      process.execPath,
      [tsx, path.join(ROOT, "apps", "worker", "src", "worker.ts")],
      {
        cwd: ROOT,
        windowsHide: true,
        // Generated image descriptions make extraction slow on CPU; a large
        // mixed collection may need longer than the default half hour.
        timeout: Number(
          process.env.AKP_BENCHMARK_WORKER_TIMEOUT_MS ?? 1_800_000,
        ),
        maxBuffer: 64 * 1024 * 1024,
        env: {
          ...process.env,
          AKP_WORKER_DRAIN: "true",
          // OCR of scanned pages takes far longer than text extraction.
          AKP_WORKER_DRAIN_DEADLINE_MS:
            process.env.AKP_WORKER_DRAIN_DEADLINE_MS ?? "1200000",
          AKP_EXTRACTOR_URL:
            process.env.AKP_EXTRACTOR_URL ?? "http://127.0.0.1:8090",
          AKP_RAW_ENDPOINT:
            process.env.AKP_RAW_ENDPOINT ?? "http://127.0.0.1:19000",
          AKP_RAW_BUCKET: process.env.AKP_RAW_BUCKET ?? "akp-raw",
          AKP_RAW_ACCESS_KEY: process.env.AKP_RAW_ACCESS_KEY ?? "akp",
          AKP_RAW_SECRET_KEY: process.env.AKP_RAW_SECRET_KEY ?? "change-me",
          AKP_EXTRACTOR_TOKEN:
            process.env.AKP_EXTRACTOR_TOKEN ??
            "local-extractor-development-token",
          AKP_LLM_PROVIDER: "disabled",
          AKP_MODEL_ROLE_POLICIES_JSON: "",
          AKP_MODEL_ENDPOINTS_JSON: "",
        },
      },
    );
    writeFileSync(
      path.join(outDir, `worker-${label}.log`),
      `${run.stdout}
${run.stderr}`,
    );
    console.log(
      `worker ${label}: ${((performance.now() - started) / 1000).toFixed(1)}s`,
    );
  };

  // 1. Ingest every file through the API.
  const jobs = new Map<string, string>();
  const shaById = new Map(
    fileManifest.files.map((file) => [file.id, file.sha256]),
  );
  for (const document of pack.documents) {
    const sourceUri = path.join(filesDir, document.file);
    const mediaType = MEDIA_TYPES[path.extname(document.file)];
    const response = await call("POST", "/v1/ingest", {
      spaceId: DEFAULT_SPACE,
      vaultId,
      sourceUri,
      expectedSha256: shaById.get(document.id),
      title: document.title,
      mediaType,
      policy: "REVIEW_REQUIRED",
      // The uploader states the document language, as an operator would; it
      // steers transcription and generated image descriptions.
      documentIntelligence: { language: document.language ?? pack.language },
    });
    if (response.status !== 202)
      throw new Error(
        `ingest ${document.id} → ${response.status} ${JSON.stringify(response.body)}`,
      );
    jobs.set(document.id, String((response.body as { jobId: string }).jobId));
  }
  await drain("extract");

  // 2. Extraction: what the reviewer would see, before any approval.
  const factsByDocument = new Map<string, string[]>();
  for (const question of pack.questions)
    if (question.gold)
      factsByDocument.set(question.gold, [
        ...(factsByDocument.get(question.gold) ?? []),
        ...question.expected,
      ]);
  const documents: DocumentOutcome[] = [];
  const reviewIds: string[] = [];
  for (const document of pack.documents) {
    const job = (
      await db.pool.query<{
        state: string;
        stage_outputs: Record<string, unknown>;
        error: unknown;
      }>("select state,stage_outputs,error from ingest_jobs where id=$1", [
        jobs.get(document.id),
      ])
    ).rows[0];
    const reviewId = job?.stage_outputs?.reviewId;
    let draft = "";
    if (typeof reviewId === "string") {
      reviewIds.push(reviewId);
      const review = await call("GET", `/v1/reviews/${reviewId}`);
      draft =
        (
          review.body as {
            impact_manifest?: { proposedChanges?: { content?: string }[] };
          }
        ).impact_manifest?.proposedChanges?.[0]?.content ?? "";
    }
    const facts = factsByDocument.get(document.id) ?? [];
    documents.push({
      id: document.id,
      format: document.format,
      jobState: job?.state ?? "MISSING",
      jobError: job?.error ? JSON.stringify(job.error).slice(0, 300) : null,
      extractedCharacters: draft.length,
      expectedFactsFound: facts.filter((fact) => containsAll(draft, [fact]))
        .length,
      expectedFactsTotal: facts.length,
      documentId: null,
      lifecycle: null,
      units: 0,
      embeddedUnits: 0,
    });
  }

  // 3. Approve, publish and index.
  for (const reviewId of reviewIds) {
    const decision = await call("POST", `/v1/reviews/${reviewId}/decision`, {
      decision: "APPROVE",
      reason: "multimodal benchmark",
    });
    if (decision.status !== 200)
      throw new Error(
        `approve ${reviewId} → ${decision.status} ${JSON.stringify(decision.body)}`,
      );
  }
  await drain("publish-index");

  const documentIdByPackId = new Map<string, string>();
  for (const outcome of documents) {
    const sha = shaById.get(outcome.id);
    const row = (
      await db.pool.query<{
        id: string;
        lifecycle: string;
        units: number;
        embedded: number;
      }>(
        // Coverage counts retrievable units: a superseded edition is not
        // embedded until a publication makes it current again.
        `select d.id,d.lifecycle,
                (select count(*)::int from knowledge_units u
                  where u.document_id=d.id and u.embedding_eligible
                    and u.lifecycle in ('ACTIVE','DISPUTED')) units,
                (select count(distinct e.unit_id)::int
                   from unit_embeddings e
                   join embedding_generations g on g.id=e.generation_id and g.status='ACTIVE'
                   join knowledge_units u on u.id=e.unit_id
                  where u.document_id=d.id) embedded
           from knowledge_documents d
          where d.vault_id=$1 and d.frontmatter->>'source_sha256'=$2
          order by d.updated_at desc limit 1`,
        [vaultId, sha],
      )
    ).rows[0];
    if (row) {
      outcome.documentId = row.id;
      outcome.lifecycle = row.lifecycle;
      outcome.units = row.units;
      outcome.embeddedUnits = row.embedded;
      documentIdByPackId.set(outcome.id, row.id);
    }
  }
  const index = (
    await db.pool.query(
      "select status,warnings,corpus_revision,vector_revision from vault_index_revisions where vault_id=$1",
      [vaultId],
    )
  ).rows[0];

  // An ingested index is reusable: raw-file-qa-evaluation.ts asks questions
  // against it without extracting the files again.
  writeFileSync(
    path.join(outDir, "ingested.json"),
    `${JSON.stringify(
      {
        pack: path.relative(ROOT, PACK_PATH).replaceAll("\\", "/"),
        packSha256: fileManifest.packSha256,
        commit: process.env.AKP_BUILD_COMMIT_SHA,
        vaultId,
        index,
        documents,
      },
      null,
      2,
    )}\n`,
  );
  if (option("ingest-only") === "true") {
    for (const document of documents)
      console.log(
        `${document.id.padEnd(28)} ${document.jobState} ${document.lifecycle} facts=${document.expectedFactsFound}/${document.expectedFactsTotal} embedded=${document.embeddedUnits}/${document.units}`,
      );
    await app.close();
    await db.close();
    return;
  }

  // 4. Questions.
  const graph = (
    await db.pool.query<{ edges: number; shared: number }>(
      `select count(*)::int edges,
              count(*) filter (where r.metadata ? 'sharedEntities')::int shared
         from knowledge_relations r
         join knowledge_documents d on d.id=r.from_document_id
        where d.vault_id=$1`,
      [vaultId],
    )
  ).rows[0];
  const extractedRelations = (
    await db.pool.query<{ job: string; relations: unknown }>(
      `select id::text job,stage_outputs->'compilation'->'relationExtraction' relations
         from ingest_jobs where vault_id=$1`,
      [vaultId],
    )
  ).rows;
  const questions: QuestionOutcome[] = [];
  for (const question of pack.questions) {
    const goldId = question.gold
      ? documentIdByPackId.get(question.gold)
      : undefined;
    const search = await call("POST", "/v1/search", {
      spaceId: DEFAULT_SPACE,
      vaultId,
      query: question.question,
      limit: 10,
    });
    type Hit = { documentId: string; sourceLocation?: { page?: number } };
    const body = search.body as {
      hits?: Hit[];
      exploratoryHits?: Hit[];
      retrievalOutcome?: string;
    };
    // The page of the highest-ranked passage from the gold document, as the
    // product reports it. Compared with the page the pack says holds the fact.
    const goldHit = [
      ...(body.hits ?? []),
      ...(body.exploratoryHits ?? []),
    ].find((hit) => hit.documentId === goldId);
    const admitted = (body.hits ?? []).map((hit) => hit.documentId);
    const candidates = [
      ...admitted,
      ...(body.exploratoryHits ?? []).map((hit) => hit.documentId),
    ];
    const rank = (list: string[]) =>
      goldId && list.includes(goldId) ? list.indexOf(goldId) + 1 : null;
    const needed = [question.gold, ...(question.related ?? [])].flatMap((id) =>
      id ? [documentIdByPackId.get(id) ?? "missing"] : [],
    );
    const coverage = (found: string[]) =>
      question.related
        ? Number(
            (
              needed.filter((id) => found.includes(id)).length / needed.length
            ).toFixed(3),
          )
        : null;
    const outcome: QuestionOutcome = {
      id: question.id,
      class: question.class,
      gold: question.gold,
      candidateRank: rank(candidates),
      admittedRank: rank(admitted),
      documentCoverage: coverage(candidates),
      retrievalOutcome: body.retrievalOutcome ?? `HTTP_${search.status}`,
      goldPage: goldHit?.sourceLocation?.page ?? null,
      expectedPage: question.page ?? null,
    };
    if (answer) {
      const response = await call("POST", "/v1/answer", {
        spaceId: DEFAULT_SPACE,
        vaultId,
        query: question.question,
        language: /^[¿¡]|[áéíóúñ]/i.test(question.question) ? "es" : "en",
      });
      const answerBody = response.body as {
        status?: string;
        reason?: string;
        answer?: string;
        evidence?: {
          documentId?: string;
          sourceLocation?: { page?: number };
        }[];
        claims?: {
          text: string;
          citation?: {
            documentId?: string;
            sourceLocation?: { page?: number };
          };
        }[];
      };
      const text = answerBody.answer ?? "";
      const abstained = answerBody.status !== "ANSWERED";
      outcome.answer = {
        status: response.status,
        answerStatus: answerBody.status ?? null,
        ...(answerBody.reason ? { reason: answerBody.reason } : {}),
        // Whether the Writer saw the gold document, and from which pages.
        contextHasGold: (answerBody.evidence ?? []).some(
          (item) => !!goldId && item.documentId === goldId,
        ),
        contextCoverage: coverage(
          (answerBody.evidence ?? []).map((item) => item.documentId ?? ""),
        ),
        contextPages: [
          ...new Set(
            (answerBody.evidence ?? []).flatMap((item) =>
              item.documentId === goldId && item.sourceLocation?.page
                ? [item.sourceLocation.page]
                : [],
            ),
          ),
        ],
        abstained,
        text: text.slice(0, 600),
        correct: question.gold
          ? !abstained && containsAll(text, question.expected)
          : abstained,
        forbiddenStated: (question.forbidden ?? []).some((value) =>
          normalize(text).includes(normalize(value)),
        ),
        citedGold: (answerBody.claims ?? []).some(
          (claim) => !!goldId && claim.citation?.documentId === goldId,
        ),
        citedPages: [
          ...new Set(
            (answerBody.claims ?? []).flatMap((claim) =>
              claim.citation?.documentId === goldId &&
              claim.citation?.sourceLocation?.page
                ? [claim.citation.sourceLocation.page]
                : [],
            ),
          ),
        ],
      };
    }
    questions.push(outcome);
    console.log(
      `${question.id.padEnd(26)} ${question.class.padEnd(22)} cand=${outcome.candidateRank ?? "-"} adm=${outcome.admittedRank ?? "-"}${outcome.answer ? ` answer=${outcome.answer.correct ? "ok" : "no"}${outcome.answer.abstained ? " (abstained)" : ""}` : ""}`,
    );
  }

  const answerable = questions.filter((question) => question.gold);
  const share = (
    items: QuestionOutcome[],
    test: (item: QuestionOutcome) => boolean,
  ) =>
    items.length
      ? Number((items.filter(test).length / items.length).toFixed(3))
      : null;
  const byClass = Object.fromEntries(
    [...new Set(questions.map((question) => question.class))].map((name) => {
      const items = questions.filter((question) => question.class === name);
      return [
        name,
        {
          n: items.length,
          candidateRecall10: share(
            items,
            (item) => item.candidateRank !== null,
          ),
          admittedRecall10: share(items, (item) => item.admittedRank !== null),
          ...(answer
            ? { answerCorrect: share(items, (item) => !!item.answer?.correct) }
            : {}),
        },
      ];
    }),
  );
  const report = {
    meta: {
      pack: path.relative(ROOT, PACK_PATH).replaceAll("\\", "/"),
      packSha256: fileManifest.packSha256,
      files: fileManifest.files,
      commit: process.env.AKP_BUILD_COMMIT_SHA,
      runAt: new Date().toISOString(),
      vector,
      rerank,
      relations: relations ?? null,
      // Optional query transformation, configured through the environment.
      queryTransform: process.env.AKP_QUERY_TRANSFORM_PROVIDER
        ? {
            provider: process.env.AKP_QUERY_TRANSFORM_PROVIDER,
            mode: process.env.AKP_QUERY_TRANSFORM_MODE ?? "always",
            model: process.env.AKP_QUERY_TRANSLATION_MODEL ?? null,
            languages: process.env.AKP_QUERY_TRANSLATION_LANGUAGES ?? null,
          }
        : null,
      answer: answer ? { writerModel } : false,
    },
    index,
    graph: { ...graph, extraction: extractedRelations },
    extraction: {
      documentsCompleted: documents.filter((document) => document.documentId)
        .length,
      documents: documents.length,
      factRecall: Number(
        (
          documents.reduce(
            (sum, document) => sum + document.expectedFactsFound,
            0,
          ) /
          Math.max(
            1,
            documents.reduce(
              (sum, document) => sum + document.expectedFactsTotal,
              0,
            ),
          )
        ).toFixed(3),
      ),
      vectorCoverage: vector
        ? Number(
            (
              documents.reduce(
                (sum, document) => sum + document.embeddedUnits,
                0,
              ) /
              Math.max(
                1,
                documents.reduce((sum, document) => sum + document.units, 0),
              )
            ).toFixed(3),
          )
        : null,
    },
    retrieval: {
      candidateRecall10: share(
        answerable,
        (item) => item.candidateRank !== null,
      ),
      admittedRecall10: share(answerable, (item) => item.admittedRank !== null),
      mrrAdmitted: Number(
        (
          answerable.reduce(
            (sum, item) =>
              sum + (item.admittedRank ? 1 / item.admittedRank : 0),
            0,
          ) / Math.max(1, answerable.length)
        ).toFixed(3),
      ),
      // Of answerable questions whose fact sits on a known page and whose
      // gold document was retrieved, the share located on the right page.
      pageAccuracy: share(
        answerable.filter(
          (item) => item.expectedPage !== null && item.candidateRank !== null,
        ),
        (item) => item.goldPage === item.expectedPage,
      ),
      unanswerableWithAdmittedHits: questions.filter(
        (item) => !item.gold && item.retrievalOutcome === "SUPPORTED",
      ).length,
    },
    ...(answer
      ? {
          answers: {
            correct: share(questions, (item) => !!item.answer?.correct),
            answerableCorrect: share(
              answerable,
              (item) => !!item.answer?.correct,
            ),
            falseAbstention: share(
              answerable,
              (item) => !!item.answer?.abstained,
            ),
            unanswerableAbstained: share(
              questions.filter((item) => !item.gold),
              (item) => !!item.answer?.abstained,
            ),
            forbiddenStated: questions.filter(
              (item) => item.answer?.forbiddenStated,
            ).length,
          },
        }
      : {}),
    byClass,
    documents,
    questions,
  };
  const file = path.join(
    outDir,
    `multimodal-${vector ? "hybrid" : "lexical"}${rerank ? "-rerank" : ""}${relations ? "-relations" : ""}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`,
  );
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  console.log(
    JSON.stringify(
      {
        extraction: report.extraction,
        retrieval: report.retrieval,
        answers: (report as { answers?: unknown }).answers ?? null,
        byClass,
      },
      null,
      2,
    ),
  );
  console.log(`report: ${file}`);
  await app.close();
  await db.close();
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 300) };
  }
}

await main();
