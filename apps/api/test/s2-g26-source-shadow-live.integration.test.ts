/**
 * Opt-in G26 security proof against an EXCLUSIVELY DISPOSABLE migrated
 * PostgreSQL/MinIO pair. Uses real bearer-authenticated HTTP and current
 * SOURCE projection/ACL/revision/object custody, but synthetic models and
 * statements. This is NOT semantic gold, production admission, or a
 * human-reviewed benchmark. Never point DATABASE_URL to a persistent DB.
 */
import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DocumentArtifact,
  SOURCE_MARKDOWN_RENDERER_VERSION,
  canonicalSourceArtifactJson,
  renderSourceArtifactMarkdown,
  type SourcePassageReference,
} from "@akp/contracts";
import type {
  S2G25SemanticModel,
  S2G25DualSemanticResult,
} from "@akp/evaluation";
import { MinioObjectStore } from "@akp/object-store";
import {
  createSourceProjectionE5Adapter,
  indexSourceProjectionE5,
} from "@akp/indexing";
import { Postgres, grantVaultMembership } from "@akp/postgres";
import { buildServer } from "../src/server.js";
import { discoverSourcePassageCandidates } from "../src/source-passage-candidates.js";
import {
  S2PinnedLocalOllamaWriter,
  type S2AtomicWriterProvider,
} from "../src/s2-local-atomic-provider.js";

const enabled =
  process.env.AKP_S2_G26_LIVE_ROUTE_TEST === "1" &&
  !!process.env.DATABASE_URL &&
  !!process.env.AKP_RAW_ENDPOINT &&
  !!process.env.AKP_RAW_BUCKET;
const run = enabled ? describe : describe.skip;
const g169Canonical = process.env.AKP_S2_DEV_G169_SOURCE_CANONICAL === "1";
const g172Duplicated = process.env.AKP_S2_DEV_G172_SOURCE_DUPLICATED === "1";
const runG169 = enabled && (g169Canonical || g172Duplicated) ? it : it.skip;
const g174Canonical =
  process.env.AKP_S2_DEV_G174_SOURCE_MULTI_CANONICAL === "1";
const g175Duplicated =
  process.env.AKP_S2_DEV_G175_SOURCE_MULTI_DUPLICATED === "1";
const g177DuplicatedReplay =
  process.env.AKP_S2_DEV_G177_SOURCE_MULTI_REPLAY === "1";
const g181GuidedCanonical =
  process.env.AKP_S2_DEV_G181_GUIDED_CANONICAL === "1";
const g184StatementsFirst =
  process.env.AKP_S2_DEV_G184_STATEMENTS_FIRST === "1";
const g187BuiltStatementsFirst =
  process.env.AKP_S2_DEV_G187_BUILT_STATEMENTS_FIRST === "1";
const g190CombinedCanonical =
  process.env.AKP_S2_DEV_G190_COMBINED_CANONICAL === "1";
const g192NewFamilyBaseline =
  process.env.AKP_S2_DEV_G192_NEW_FAMILY_BASELINE === "1";
const g193NewFamilyOrdered =
  process.env.AKP_S2_DEV_G193_NEW_FAMILY_ORDERED === "1";
const g195SegmentedIdRecall =
  process.env.AKP_S2_DEV_G195_SEGMENTED_ID_RECALL === "1";
const g196SignedIdRecall = process.env.AKP_S2_DEV_G196_SIGNED_ID_RECALL === "1";
const g200RequiredShortId =
  process.env.AKP_S2_DEV_G200_CODE_REQUIRED_RECALL === "1";
const g197ClaimsOnly = process.env.AKP_S2_DEV_G197_CLAIMS_ONLY === "1";
const g205CompactNative = process.env.AKP_S2_DEV_G205_COMPACT_NATIVE === "1";
const g207FamilyCompactCodes =
  process.env.AKP_S2_DEV_G207_COMPACT_CODES === "1";
const g211PhaseAttribution =
  process.env.AKP_S2_DEV_G211_PHASE_ATTRIBUTION === "1";
const g214ParallelReader = process.env.AKP_S2_DEV_G214_PARALLEL_READER === "1";
const g217ContextPhases = process.env.AKP_S2_DEV_G217_CONTEXT_PHASES === "1";
const g218ReaderDeferred = process.env.AKP_S2_DEV_G218_DEFER_READER === "1";
const g222RequestScopedReader =
  process.env.AKP_S2_DEV_G222_REQUEST_SCOPED_READER === "1";
const g230GuidedMultisource =
  process.env.AKP_S2_DEV_G230_GUIDED_MULTISOURCE === "1";
const g241ClausePriority = process.env.AKP_S2_DEV_G241_CLAUSE_PRIORITY === "1";
const g232ClauseCoverage =
  process.env.AKP_S2_DEV_G232_TWO_CLAUSE_COVERAGE === "1" || g241ClausePriority;
const g228SourceE5 =
  process.env.AKP_S2_DEV_G228_TWO_SOURCE_E5 === "1" ||
  g230GuidedMultisource ||
  g232ClauseCoverage;
const g238LexicalHttp = process.env.AKP_S2_DEV_G238_SOURCE_ID_HTTP === "1";
const g249WriterHttp = process.env.AKP_S2_DEV_G249_200_WRITER === "1";
const g251CodefreeHttp = process.env.AKP_S2_DEV_G251_CODEFREE_HTTP === "1";
const g248CohortHttp =
  process.env.AKP_S2_DEV_G248_200_HTTP === "1" ||
  g249WriterHttp ||
  g251CodefreeHttp;
const runG248 =
  enabled && g248CohortHttp && !g249WriterHttp && !g251CodefreeHttp
    ? it
    : it.skip;
const runG249 = enabled && g249WriterHttp ? it : it.skip;
const runG251 = enabled && g251CodefreeHttp ? it : it.skip;
type G248Document = {
  id: string;
  family: string;
  vault: "A" | "B";
  actor: string;
  body: string;
  originalText: string;
  originalSha256: string;
};
type G248Case = {
  id: string;
  family: string;
  vault: "A" | "B";
  language: "en" | "es";
  stratum: string;
  query: string;
  questionSha256: string;
  expectedSourceIds: string[];
  expectedActors: string[];
  answerability: "SUPPORTED" | "NOT_SUPPORTED";
};
type G248Cohort = {
  schema: string;
  documents: G248Document[];
  cases: G248Case[];
  corpusSourceCount: number;
  caseCount: number;
};
const g227RealTwoSource =
  process.env.AKP_S2_DEV_G227_TWO_SOURCE_QWEN === "1" ||
  g228SourceE5 ||
  g238LexicalHttp;
const g224EvalRunDenial =
  process.env.AKP_S2_DEV_G224_SCOPED_EVAL_DENIAL === "1";
const runG238 = enabled && g238LexicalHttp ? it : it.skip;
const runG224 = enabled && g224EvalRunDenial ? it : it.skip;
const deferredReaderEval =
  g218ReaderDeferred || g222RequestScopedReader || g227RealTwoSource;
const contextPhaseEval = g217ContextPhases || deferredReaderEval;
const newFamily =
  g192NewFamilyBaseline ||
  g193NewFamilyOrdered ||
  g195SegmentedIdRecall ||
  g196SignedIdRecall ||
  g200RequiredShortId ||
  g207FamilyCompactCodes;
const runG195 =
  enabled &&
  (g195SegmentedIdRecall || g196SignedIdRecall || g200RequiredShortId)
    ? it
    : it.skip;
const runG174 =
  enabled &&
  (g174Canonical ||
    g175Duplicated ||
    g177DuplicatedReplay ||
    g181GuidedCanonical ||
    g184StatementsFirst ||
    g187BuiltStatementsFirst ||
    g190CombinedCanonical ||
    g197ClaimsOnly ||
    g205CompactNative ||
    g207FamilyCompactCodes ||
    g211PhaseAttribution ||
    g214ParallelReader ||
    contextPhaseEval ||
    g227RealTwoSource ||
    newFamily)
    ? it
    : it.skip;
const sha = (s: string | Uint8Array) =>
  createHash("sha256").update(s).digest("hex");
const orgId = randomUUID();
const spaceId = randomUUID();
const vaultId = randomUUID();
const userId = randomUUID();
const sourceId = randomUUID();
const artifactId = randomUUID();
const packetId = randomUUID();
// The held-out development family is new to G192/G193, not independent gold.
const sourceBody = g227RealTwoSource
  ? "Mara Ives calibrated module VM-27 on 7 March 2025."
  : newFamily
    ? "Asha Venn installed filter ZF-18 on 3 June 2025. Bren Tal replaced filter ZF-19 on 4 June 2025."
    : "rustup manages Rust versions and tools.";
const g227SecondBody =
  "Devika Noor approved inspection permit IP-73 for module VM-27 on 11 March 2025.";
const g227SecondRawText = "Intro line\n" + g227SecondBody + "\nClosing line";
const g227SecondRaw = Buffer.from(g227SecondRawText, "utf8");
const g227SecondSourceId = randomUUID();
const g227SecondArtifactId = randomUUID();
const rawText = "Intro line\n" + sourceBody + "\nClosing line";
const raw = Buffer.from(rawText, "utf8");
const question = g227RealTwoSource
  ? "Who calibrated module VM-27?"
  : newFamily
    ? "Who installed filter ZF-18?"
    : "Which tool manages Rust versions and tools?";
const token = "akp-g26-full-" + randomUUID();
const scopedToken = "akp-g26-limited-" + randomUUID();
const noEvalToken = "akp-g224-no-eval-" + randomUUID();
const otherUserId = randomUUID();
const otherVaultId = randomUUID();
const otherToken = "akp-g26-other-vault-" + randomUUID();
const otherPacketId = randomUUID();
const otherPacketHash = sha("g26 other packet " + otherPacketId);
const packetHash = sha("g26 packet " + packetId);

run("G26 live SOURCE-bound dual-semantic opt-in", () => {
  let db: Postgres;
  let app: ReturnType<typeof buildServer>;
  let base = "";
  let g248Cohort: G248Cohort | null = null;
  let g249ActiveCase: {
    caseId: string;
    sectionToDocument: Map<string, string>;
    sourceActorByDocument: Map<string, string>;
  } | null = null;
  const g249ModelObservations: Array<{
    caseId: string;
    requestSha256: string;
    responseSha256: string;
    parsed: boolean;
    abstained: boolean | null;
    claims: number;
    wrongOriginalCitation: boolean;
    actorWithBoundCitation: number;
    actorMissingFromClaim: number;
    boundActorDocuments: string[];
  }> = [];
  const g248Originals = new Map<
    string,
    {
      sourceId: string;
      sourceArtifactId: string;
      vaultId: string;
      sourceSha256: string;
    }
  >();
  let writerCalls = 0;
  let semanticCalls = 0;
  let onSemantic: () => Promise<void> = async () => {};
  const privateResults: S2G25DualSemanticResult[] = [];
  let provider: S2AtomicWriterProvider = {
    id: "g26-synthetic-transport-only",
    model: "g26-synthetic-writer",
    modelDigestSha256: sha("g26 synthetic writer"),
    codeCommitSha: "c".repeat(40),
    async generate() {
      writerCalls++;
      return Buffer.from(
        JSON.stringify({
          done: true,
          done_reason: "stop",
          prompt_eval_count: 220,
          eval_count: 24,
          message: {
            role: "assistant",
            content: JSON.stringify({
              answerText: sourceBody,
              abstained: false,
              statements: [{ text: sourceBody, citationId: "SECTION1" }],
            }),
          },
        }),
      );
    },
  };
  const reviewers: S2G25SemanticModel[] = ["g26-alpha", "g26-beta"].map(
    (modelFamily) => ({
      modelFamily,
      modelDigestSha256: sha(modelFamily),
      config: {
        questionRelevanceProbe: {
          id: modelFamily + "-question@1",
          verify: async () => {
            semanticCalls++;
            await onSemantic();
            return {
              decision: "INSUFFICIENT" as const,
              reason: "QUESTION_UNCERTAIN",
            };
          },
        },
        claimEntailmentProbe: {
          id: modelFamily + "-claim@1",
          verify: async () => ({
            decision: "INSUFFICIENT" as const,
            reason: "CLAIM_UNCERTAIN",
          }),
        },
      },
    }),
  );
  const post = async (credential: string, id = packetId, digest = packetHash) =>
    fetch(base + "/v1/s2/source-discovery/generate-audit", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + credential,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        packetId: id,
        packetHash: digest,
        language: "en",
      }),
      signal: AbortSignal.timeout(30_000),
    });

  beforeAll(
    async () => {
      // Explicit operator consent and loopback endpoints, never arbitrary DB.
      if (
        process.env.AKP_S2_G26_LIVE_ROUTE_TEST !== "1" ||
        new URL(process.env.DATABASE_URL!).hostname !== "127.0.0.1" ||
        new URL(process.env.AKP_RAW_ENDPOINT!).hostname !== "127.0.0.1"
      )
        throw new Error("G26_DISPOSABLE_LOOPBACK_TARGET_REQUIRED");
      db = new Postgres(process.env.DATABASE_URL!);
      const store = new MinioObjectStore({
        endpoint: process.env.AKP_RAW_ENDPOINT!,
        accessKey: process.env.AKP_RAW_ACCESS_KEY!,
        secretKey: process.env.AKP_RAW_SECRET_KEY!,
        bucket: process.env.AKP_RAW_BUCKET!,
      });
      if (g249WriterHttp) {
        if (
          process.env.AKP_S2_G249_PRIVATE_OLLAMA !== "http://127.0.0.1:11439" ||
          process.env.AKP_S2_SOURCE_TWO_CLAUSE_COVERAGE_EVAL_ENABLED !==
            "true" ||
          process.env.AKP_S2_SOURCE_CLAUSE_FIRST_EVAL_ENABLED !== "true" ||
          process.env.AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED !== "true" ||
          process.env.AKP_S2_SOURCE_STATEMENTS_FIRST_EVAL_ENABLED !== "true" ||
          process.env.AKP_S2_SOURCE_COMPACT_CONTEXT_EVAL_ENABLED !== "true" ||
          process.env.AKP_S2_ATOMIC_WRITER_EVAL_ENABLED !== "true"
        )
          throw Error("G249_REFUSE_UNPINNED_OR_UNPROTECTED_WRITER");
        const native = new S2PinnedLocalOllamaWriter({
          model: "qwen2.5:7b-instruct",
          modelDigestSha256:
            "845dbda0ea48ed749caafd9e6037047aa19acfcfd82e704d7ca97d631a0b697e",
          codeCommitSha: "1b26e5698c44acd6932590b3a1c22acd5a5d11fe",
          baseUrl: "http://127.0.0.1:11439",
        });
        provider = {
          id: native.id,
          model: native.model,
          modelDigestSha256: native.modelDigestSha256,
          codeCommitSha: native.codeCommitSha,
          async generate(requestBytes: Uint8Array) {
            if (!g249ActiveCase)
              throw Error("G249_MODEL_CALLED_WITHOUT_ACTIVE_CASE");
            writerCalls++;
            const generated = await native.generate(requestBytes);
            let parsed = false;
            let abstained: boolean | null = null;
            let claims = 0;
            let wrongOriginalCitation = false;
            let actorWithBoundCitation = 0;
            let actorMissingFromClaim = 0;
            const boundActorDocuments: string[] = [];
            try {
              const envelope = JSON.parse(
                Buffer.from(generated).toString("utf8"),
              ) as {
                message?: { content?: string };
              };
              const result = JSON.parse(envelope.message?.content ?? "") as {
                abstained?: unknown;
                statements?: Array<{ text?: unknown; citationId?: unknown }>;
              };
              if (
                typeof result.abstained === "boolean" &&
                Array.isArray(result.statements) &&
                result.statements.every(
                  (s) =>
                    typeof s.text === "string" &&
                    typeof s.citationId === "string",
                )
              ) {
                parsed = true;
                abstained = result.abstained;
                claims = result.statements.length;
                for (const statement of result.statements) {
                  const claimedSource = g249ActiveCase.sectionToDocument.get(
                    statement.citationId as string,
                  );
                  const actor = claimedSource
                    ? g249ActiveCase.sourceActorByDocument.get(claimedSource)
                    : null;
                  if (!claimedSource || !actor) wrongOriginalCitation = true;
                  else if ((statement.text as string).includes(actor)) {
                    actorWithBoundCitation++;
                    boundActorDocuments.push(claimedSource!);
                  } else {
                    actorMissingFromClaim++;
                  }
                }
              }
            } catch {
              // Only structural and source-identity metadata enters the receipt.
            }
            g249ModelObservations.push({
              caseId: g249ActiveCase.caseId,
              requestSha256: sha(requestBytes),
              responseSha256: sha(generated),
              parsed,
              abstained,
              claims,
              wrongOriginalCitation,
              actorWithBoundCitation,
              actorMissingFromClaim,
              boundActorDocuments,
            });
            return generated;
          },
        };
      }
      app = buildServer({
        s2AtomicWriterProvider: provider,
        s2G25SemanticReviewers: reviewers,
        s2G25PrivateSink: (result) => {
          privateResults.push(result);
        },
      });
      await db.pool.query(
        "insert into organizations(id,slug,name) values($1,$2,'G26 disposable')",
        [orgId, "g26-" + orgId.slice(0, 8)],
      );
      await db.pool.query(
        "insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path) " +
          "values($1,$2,$3,'G26 disposable','PRIVATE',$4)",
        [spaceId, orgId, "g26-" + spaceId.slice(0, 8), "test/g26/" + spaceId],
      );
      await db.pool.query(
        "insert into users(id,email,display_name) values($1,$2,'G26 synthetic human')",
        [userId, "g26-" + userId + "@example.test"],
      );
      await db.pool.query(
        "insert into memberships(user_id,space_id,role) values($1,$2,'ADMIN')",
        [userId, spaceId],
      );
      await db.pool.query(
        "insert into users(id,email,display_name) values($1,$2,'G26 other vault principal')",
        [otherUserId, "g26-" + otherUserId + "@example.test"],
      );
      await db.pool.query(
        "insert into memberships(user_id,space_id,role) values($1,$2,'ADMIN')",
        [otherUserId, spaceId],
      );
      await db.pool.query(
        "insert into vaults(id,space_id,canonical_path,name,read_only,current_revision," +
          "vault_key,local_path,visibility,enabled) " +
          "values($1,$2,$3,'G26 disposable',true,'g26:r1',$4,$3,'PRIVATE',true)",
        [vaultId, spaceId, "test/g26/" + vaultId, "g26-" + vaultId.slice(0, 8)],
      );
      await db.pool.query(
        "insert into vaults(id,space_id,canonical_path,name,read_only,current_revision," +
          "vault_key,local_path,visibility,enabled) " +
          "values($1,$2,$3,'G26 isolated second vault',true,'g26:r1',$4,$3,'PRIVATE',true)",
        [
          otherVaultId,
          spaceId,
          "test/g26/" + otherVaultId,
          "g26-" + otherVaultId.slice(0, 8),
        ],
      );
      const permissions = [
        "eval:run",
        "source:read",
        "knowledge:read",
        "admin",
      ];
      await grantVaultMembership(db, {
        userId,
        vaultId,
        role: "ADMIN",
        permissions,
      });
      await grantVaultMembership(db, {
        userId: otherUserId,
        vaultId: otherVaultId,
        role: "ADMIN",
        permissions,
      });
      await db.pool.query(
        "insert into api_tokens(user_id,token_hash,label,scopes) " +
          "values($1,$2,'G26 isolated other vault',$3::jsonb)",
        [
          otherUserId,
          sha(otherToken),
          JSON.stringify({
            spaces: [{ spaceId, pathPrefix: null, permissions }],
          }),
        ],
      );
      for (const [value, pathPrefix] of [
        [token, null],
        [scopedToken, "docs/"],
      ] as const) {
        await db.pool.query(
          "insert into api_tokens(user_id,token_hash,label,scopes) " +
            "values($1,$2,'G26 disposable',$3::jsonb)",
          [
            userId,
            sha(value),
            JSON.stringify({
              spaces: [{ spaceId, pathPrefix, permissions }],
            }),
          ],
        );
      }

      if (g224EvalRunDenial) {
        // The SAME human and vault read rights, but bearer scope intentionally
        // excludes eval:run. A role-level ADMIN grant must not override it.
        await db.pool.query(
          "insert into api_tokens(user_id,token_hash,label,scopes) " +
            "values($1,$2,'G224 no eval bearer',$3::jsonb)",
          [
            userId,
            sha(noEvalToken),
            JSON.stringify({
              spaces: [
                {
                  spaceId,
                  pathPrefix: null,
                  permissions: ["knowledge:read", "source:read"],
                },
              ],
            }),
          ],
        );
      }
      const rawRef = await store.putImmutable({
        stream: Readable.from([raw]),
        expectedSha256: sha(raw),
        mediaType: "text/markdown",
      });
      await db.pool.query(
        "insert into sources(id,space_id,vault_id,title,source_uri,media_type," +
          "sha256,byte_size,object_key,status,metadata) " +
          "values($1,$2,$3,'G26 source',$4,'text/markdown',$5,$6,$7,'ACTIVE','{}'::jsonb)",
        [
          sourceId,
          spaceId,
          vaultId,
          "https://example.test/g26/" + sourceId,
          rawRef.sha256,
          rawRef.bytes,
          rawRef.key,
        ],
      );
      const artifact = DocumentArtifact.parse({
        source_id: sourceId,
        source_hash: sha(raw),
        media_type: "text/markdown",
        extractor: "g26-fixture",
        extractor_version: "1",
        configuration: {},
        paragraphs: [
          {
            id: "g26-p1",
            kind: "paragraph",
            text: sourceBody,
            locator: {
              kind: "source",
              source_hash: sha(raw),
              heading_path: [],
            },
          },
        ],
      });
      const markdown = renderSourceArtifactMarkdown(artifact);
      expect(markdown).toBe(sourceBody);
      const markdownSha = sha(markdown);
      await db.pool.query(
        "insert into source_artifacts(id,source_id,kind,object_key,source_hash," +
          "extractor,extractor_version,quality,metadata,document_artifact," +
          "artifact_schema_version,configuration_hash,structured_content_hash," +
          "source_markdown,source_markdown_hash,source_markdown_renderer_version) " +
          "values($1,$2,'document-artifact',$3,$4,'g26-fixture','1','HIGH'," +
          "'{}'::jsonb,$5::jsonb,'1.0',$6,$7,$8,$9,$10)",
        [
          artifactId,
          sourceId,
          "g26/synthetic-structured.json",
          sha(raw),
          JSON.stringify(artifact),
          sha(canonicalSourceArtifactJson(artifact.configuration)),
          sha(canonicalSourceArtifactJson(artifact)),
          markdown,
          markdownSha,
          SOURCE_MARKDOWN_RENDERER_VERSION,
        ],
      );
      await db.pool.query(
        "insert into source_projection_units(source_artifact_id,source_id," +
          "source_sha256,markdown_sha256,unit_key,unit_type,heading_path," +
          "body,body_sha256,source_span_sha256,locator,structural_order) " +
          "values($1,$2,$3,$4,'unit-1','paragraph','{}',$5,$6,$7,$8::jsonb,1)",
        [
          artifactId,
          sourceId,
          sha(raw),
          markdownSha,
          sourceBody,
          sha(sourceBody),
          sha(sourceBody),
          JSON.stringify({ startChar: 0, endChar: sourceBody.length }),
        ],
      );
      if (g227RealTwoSource) {
        // G227: genuinely separate SOURCE record, immutable original object,
        // document artifact and indexed projection. No governed knowledge.
        const secondRef = await store.putImmutable({
          stream: Readable.from([g227SecondRaw]),
          expectedSha256: sha(g227SecondRaw),
          mediaType: "text/markdown",
        });
        await db.pool.query(
          "insert into sources(id,space_id,vault_id,title,source_uri,media_type," +
            "sha256,byte_size,object_key,status,metadata) " +
            "values($1,$2,$3,'G227 independent permit',$4,'text/markdown',$5,$6,$7,'ACTIVE','{}'::jsonb)",
          [
            g227SecondSourceId,
            spaceId,
            vaultId,
            "https://example.test/g227/" + g227SecondSourceId,
            secondRef.sha256,
            secondRef.bytes,
            secondRef.key,
          ],
        );
        const secondArtifact = DocumentArtifact.parse({
          source_id: g227SecondSourceId,
          source_hash: sha(g227SecondRaw),
          media_type: "text/markdown",
          extractor: "g227-fixture",
          extractor_version: "1",
          configuration: {},
          paragraphs: [
            {
              id: "g227-p1",
              kind: "paragraph",
              text: g227SecondBody,
              locator: {
                kind: "source",
                source_hash: sha(g227SecondRaw),
                heading_path: [],
              },
            },
          ],
        });
        const secondMarkdown = renderSourceArtifactMarkdown(secondArtifact);
        expect(secondMarkdown).toBe(g227SecondBody);
        await db.pool.query(
          "insert into source_artifacts(id,source_id,kind,object_key,source_hash," +
            "extractor,extractor_version,quality,metadata,document_artifact," +
            "artifact_schema_version,configuration_hash,structured_content_hash," +
            "source_markdown,source_markdown_hash,source_markdown_renderer_version) " +
            "values($1,$2,'document-artifact',$3,$4,'g227-fixture','1','HIGH'," +
            "'{}'::jsonb,$5::jsonb,'1.0',$6,$7,$8,$9,$10)",
          [
            g227SecondArtifactId,
            g227SecondSourceId,
            "g227/synthetic-structured.json",
            sha(g227SecondRaw),
            JSON.stringify(secondArtifact),
            sha(canonicalSourceArtifactJson(secondArtifact.configuration)),
            sha(canonicalSourceArtifactJson(secondArtifact)),
            secondMarkdown,
            sha(secondMarkdown),
            SOURCE_MARKDOWN_RENDERER_VERSION,
          ],
        );
        await db.pool.query(
          "insert into source_projection_units(source_artifact_id,source_id," +
            "source_sha256,markdown_sha256,unit_key,unit_type,heading_path," +
            "body,body_sha256,source_span_sha256,locator,structural_order) " +
            "values($1,$2,$3,$4,'unit-2','paragraph','{}',$5,$6,$7,$8::jsonb,1)",
          [
            g227SecondArtifactId,
            g227SecondSourceId,
            sha(g227SecondRaw),
            sha(secondMarkdown),
            g227SecondBody,
            sha(g227SecondBody),
            sha(g227SecondBody),
            JSON.stringify({ startChar: 0, endChar: g227SecondBody.length }),
          ],
        );
      }
      if (g228SourceE5) {
        if (process.env.AKP_SOURCE_VECTOR_ENABLED !== "true")
          throw Error("G228_SOURCE_E5_FLAG_REQUIRED");
        // Reuse the operational SOURCE E5 index and its all-units-ready gate,
        // never fake embeddings or write a READY marker manually.
        const adapter = createSourceProjectionE5Adapter(true);
        const first = await indexSourceProjectionE5(db, artifactId, adapter);
        const second = await indexSourceProjectionE5(
          db,
          g227SecondArtifactId,
          adapter,
        );
        expect(first.units).toBe(1);
        expect(second.units).toBe(1);
        expect(first.reused).toBe(false);
        expect(second.reused).toBe(false);
      }
      if (g248CohortHttp) {
        const database = new URL(process.env.DATABASE_URL!);
        if (
          database.hostname !== "127.0.0.1" ||
          database.pathname !==
            (g249WriterHttp
              ? "/akp_s2_g249_test_isolated"
              : "/akp_s2_g248_test_isolated") ||
          process.env.AKP_RAW_ENDPOINT !== "http://127.0.0.1:59012" ||
          process.env.AKP_RAW_BUCKET !==
            (g249WriterHttp
              ? "s2-g249-source-lab"
              : g251CodefreeHttp
                ? "s2-g251-source-lab"
                : "s2-g248-source-lab") ||
          process.env.AKP_SOURCE_VECTOR_ENABLED !== "true" ||
          process.env.AKP_S2_SOURCE_DISCOVERY_SHADOW_ENABLED !== "true" ||
          process.env.AKP_S2_CONTEXT_DEFER_SOURCE_READER_EVAL_ENABLED !== "true"
        )
          throw Error("G248_REFUSE_CROSS_LAB_OR_MISSING_SOURCE_GUARD");
        const cohortFile = path.resolve(
          import.meta.dirname,
          "../../../evals/fixtures/s2-g248-200-development/cohort.json",
        );
        const manifestFile = path.resolve(
          import.meta.dirname,
          "../../../evals/fixtures/s2-g248-200-development/manifest.json",
        );
        const bytes = await readFile(cohortFile);
        const manifest = JSON.parse(await readFile(manifestFile, "utf8")) as {
          cohortSha256: string;
        };
        if (sha(bytes) !== manifest.cohortSha256)
          throw Error("G248_FROZEN_CORPUS_HASH_MISMATCH");
        const cohort = JSON.parse(bytes.toString("utf8")) as G248Cohort;
        if (
          cohort.schema !== "akp.s2.g248.200-authored-synthetic-dev.v1" ||
          cohort.corpusSourceCount !== 40 ||
          cohort.caseCount !== 200 ||
          cohort.documents.length !== 40 ||
          cohort.cases.length !== 200
        )
          throw Error("G248_FROZEN_CORPUS_INVALID");
        g248Cohort = cohort;
        const e5 = createSourceProjectionE5Adapter(true);
        if (g251CodefreeHttp) {
          // The G26 fixture original is ACTIVE in vault A. Indexing 40/41
          // disabled E5 on that entire vault under the all-units-ready gate.
          const baseIndexed = await indexSourceProjectionE5(db, artifactId, e5);
          if (baseIndexed.units !== 1)
            throw Error("G251_BASE_ORIGINAL_NOT_E5_READY");
        }
        for (const doc of cohort.documents) {
          const docVaultId = doc.vault === "A" ? vaultId : otherVaultId;
          const originalBytes = Buffer.from(doc.originalText, "utf8");
          if (sha(originalBytes) !== doc.originalSha256)
            throw Error("G248_ORIGINAL_SHA_MISMATCH " + doc.id);
          const sourceIdForDoc = randomUUID();
          const artifactIdForDoc = randomUUID();
          const rawRef = await store.putImmutable({
            stream: Readable.from([originalBytes]),
            expectedSha256: doc.originalSha256,
            mediaType: "text/markdown",
          });
          await db.pool.query(
            "insert into sources(id,space_id,vault_id,title,source_uri,media_type," +
              "sha256,byte_size,object_key,status,metadata) " +
              "values($1,$2,$3,$4,$5,'text/markdown',$6,$7,$8,'ACTIVE','{}'::jsonb)",
            [
              sourceIdForDoc,
              spaceId,
              docVaultId,
              "G248 " + doc.id,
              "https://example.test/g248/" + doc.id,
              rawRef.sha256,
              rawRef.bytes,
              rawRef.key,
            ],
          );
          const artifact = DocumentArtifact.parse({
            source_id: sourceIdForDoc,
            source_hash: doc.originalSha256,
            media_type: "text/markdown",
            extractor: "g248-fixture",
            extractor_version: "1",
            configuration: {},
            paragraphs: [
              {
                id: "g248-p1",
                kind: "paragraph",
                text: doc.body,
                locator: {
                  kind: "source",
                  source_hash: doc.originalSha256,
                  heading_path: [],
                },
              },
            ],
          });
          const markdown = renderSourceArtifactMarkdown(artifact);
          if (markdown !== doc.body) throw Error("G248_MARKDOWN_MISMATCH");
          await db.pool.query(
            "insert into source_artifacts(id,source_id,kind,object_key,source_hash," +
              "extractor,extractor_version,quality,metadata,document_artifact," +
              "artifact_schema_version,configuration_hash,structured_content_hash," +
              "source_markdown,source_markdown_hash,source_markdown_renderer_version) " +
              "values($1,$2,'document-artifact',$3,$4,'g248-fixture','1','HIGH'," +
              "'{}'::jsonb,$5::jsonb,'1.0',$6,$7,$8,$9,$10)",
            [
              artifactIdForDoc,
              sourceIdForDoc,
              "g248/" + doc.id + "/synthetic-structured.json",
              doc.originalSha256,
              JSON.stringify(artifact),
              sha(canonicalSourceArtifactJson(artifact.configuration)),
              sha(canonicalSourceArtifactJson(artifact)),
              markdown,
              sha(markdown),
              SOURCE_MARKDOWN_RENDERER_VERSION,
            ],
          );
          await db.pool.query(
            "insert into source_projection_units(source_artifact_id,source_id," +
              "source_sha256,markdown_sha256,unit_key,unit_type,heading_path," +
              "body,body_sha256,source_span_sha256,locator,structural_order) " +
              "values($1,$2,$3,$4,'unit-1','paragraph','{}',$5,$6,$7,$8::jsonb,1)",
            [
              artifactIdForDoc,
              sourceIdForDoc,
              doc.originalSha256,
              sha(markdown),
              doc.body,
              sha(doc.body),
              sha(doc.body),
              JSON.stringify({ startChar: 0, endChar: doc.body.length }),
            ],
          );
          g248Originals.set(doc.id, {
            sourceId: sourceIdForDoc,
            sourceArtifactId: artifactIdForDoc,
            vaultId: docVaultId,
            sourceSha256: doc.originalSha256,
          });
          const indexed = await indexSourceProjectionE5(
            db,
            artifactIdForDoc,
            e5,
          );
          if (indexed.units !== 1) throw Error("G248_E5_INDEX_NOT_READY");
        }
        expect(g248Originals.size).toBe(40);
      }
      const reference: SourcePassageReference = {
        kind: "SOURCE_PASSAGE",
        candidateOnly: true,
        canonicalKnowledge: false,
        sourceId,
        sourceArtifactId: artifactId,
        vaultId,
        sourceSha256: sha(raw),
        markdownSha256: markdownSha,
        unitKey: "unit-1",
        bodySha256: sha(sourceBody),
        originalSpanSha256: sha(sourceBody),
        locator: { startChar: 0, endChar: sourceBody.length },
      };
      const packet = {
        packetMode: "FULL_CONTEXT_PACKET",
        packetId,
        packetHash,
        query: question,
        intent: "FACT_LOOKUP",
        corpusRevision: "g26:r1",
        status: "INSUFFICIENT_KNOWLEDGE",
        indexRevisions: {},
        retrievalConfiguration: {},
        scope: { spaceId, vaultIds: [vaultId], federated: false },
        generatedAt: new Date().toISOString(),
        budget: {
          maxTokens: 1024,
          usedTokens: 200,
          contentTokens: 100,
          metadataTokens: 100,
          serializedTokens: 200,
          tokenizer: {
            id: "g26-fixture",
            label: "g26-fixture",
            quality: "EXACT",
            approximate: false,
            source: "injected",
          },
        },
        mode: "SOURCE_BACKED",
        requestedContextLevel: "L2",
        searchedChannels: ["lexical"],
        sections: [],
        sourceDiscovery: {
          candidateOnly: true,
          status: "SEARCHED",
          references: [reference],
        },
        citations: [],
        gaps: [],
        conflicts: [],
        requiredActions: [],
        recommendedActions: [],
        continuations: [],
      };
      await db.pool.query(
        "insert into context_packets(id,space_id,vault_id,actor_id," +
          "corpus_revision,query_hash,packet_hash,request,packet,scope) " +
          "values($1,$2,$3,$4,'g26:r1',$5,$6,$7::jsonb,$8::jsonb,$9::jsonb)",
        [
          packetId,
          spaceId,
          vaultId,
          userId,
          sha(question),
          packetHash,
          JSON.stringify({
            spaceId,
            vaultId,
            vaultIds: [vaultId],
            query: question,
            mode: "SOURCE_BACKED",
            includeSourceCandidates: true,
          }),
          JSON.stringify(packet),
          JSON.stringify({ spaceId, vaultIds: [vaultId], federated: false }),
        ],
      );
      // Deliberately adversarial stored packet: a second human has access to
      // the same space but only a DIFFERENT vault. Even if a packet were forged
      // into persistence, SOURCE ACL must still deny first-vault originals.
      await db.pool.query(
        "insert into context_packets(id,space_id,vault_id,actor_id," +
          "corpus_revision,query_hash,packet_hash,request,packet,scope) " +
          "values($1,$2,$3,$4,'g26:r1',$5,$6,$7::jsonb,$8::jsonb,$9::jsonb)",
        [
          otherPacketId,
          spaceId,
          vaultId,
          otherUserId,
          sha(question),
          otherPacketHash,
          JSON.stringify({
            spaceId,
            vaultId,
            vaultIds: [vaultId],
            query: question,
            mode: "SOURCE_BACKED",
            includeSourceCandidates: true,
          }),
          JSON.stringify({
            ...packet,
            packetId: otherPacketId,
            packetHash: otherPacketHash,
          }),
          JSON.stringify({ spaceId, vaultIds: [vaultId], federated: false }),
        ],
      );
      await app.ready();
      base = await app.listen({ host: "127.0.0.1", port: 0 });
    },
    g248CohortHttp ? 480_000 : 90_000,
  );

  afterAll(async () => {
    if (app) await app.close();
    if (db) await db.close();
    // Teardown uses docker compose -p akp-s2-g26-20261104 down -v.
  });

  it("reauthorizes current SOURCE through real HTTP, PostgreSQL and MinIO without admission", async () => {
    const response = await post(token);
    const body = (await response.json()) as Record<string, unknown>;
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body.status).toBe("SOURCE_WRITER_CLAIM_REVIEW_REQUIRED");
    expect(body.g25ShadowStatus).toBe("WITHHELD_SEMANTIC_VETO");
    expect(body.productionAdmission).toBe(false);
    expect(body.releaseGateAccepted).toBe(false);
    expect(writerCalls).toBe(1);
    expect(semanticCalls).toBeGreaterThan(0);
    expect(privateResults).toHaveLength(1);
    expect(privateResults[0]!.productionAdmission).toBe(false);
    expect(JSON.stringify(privateResults[0])).not.toContain(sourceBody);
    expect(JSON.stringify(body)).not.toContain(sourceBody);
    expect(JSON.stringify(body)).not.toContain(rawText);
  });

  it("G26-C compares bound PostgreSQL full-content OR vs unchanged eight-anchor SOURCE recall", async () => {
    const beforeWriter = writerCalls;
    const beforeSemantic = semanticCalls;
    const beforePrivate = privateResults.length;
    // The existing SOURCE 2-of-first-8 anchor selector already tolerates
    // missing query words. This synthetic case targets its bounded
    // FIRST-EIGHT cutoff, not a nonexistent all-terms conjunction.
    const question =
      "Which manual chapter overview guidance explains standard practices " +
      "recommendations about Rust versions and tools?";
    const common = {
      spaceId,
      authorizedSourceVaultIds: [vaultId],
      query: question,
      limit: 4,
    };
    const strict = await discoverSourcePassageCandidates(db, common);
    expect(strict).toHaveLength(0);
    const priorFlag = process.env.AKP_S2_SOURCE_PARTIAL_SQL_EVAL_ENABLED;
    process.env.AKP_S2_SOURCE_PARTIAL_SQL_EVAL_ENABLED = "true";
    try {
      const partial = await discoverSourcePassageCandidates(db, {
        ...common,
        recallMode: "PARTIAL_SQL_EVAL",
      });
      expect(partial).toHaveLength(1);
      expect(partial[0]).toMatchObject({
        kind: "SOURCE_PASSAGE",
        sourceId,
        vaultId,
        sourceArtifactId: artifactId,
        candidateOnly: true,
        canonicalKnowledge: false,
        body: sourceBody,
        bodySha256: sha(sourceBody),
        sourceSha256: sha(raw),
      });
      expect(
        await discoverSourcePassageCandidates(db, {
          ...common,
          authorizedSourceVaultIds: [otherVaultId],
          recallMode: "PARTIAL_SQL_EVAL",
        }),
      ).toEqual([]);
      expect(
        await discoverSourcePassageCandidates(db, {
          ...common,
          authorizedSourceVaultIds: [],
          recallMode: "PARTIAL_SQL_EVAL",
        }),
      ).toEqual([]);
      // SQL OR alone can match one token. Native overlap must reject this.
      expect(
        await discoverSourcePassageCandidates(db, {
          ...common,
          query: "Which telescope monitors rust spectrometric airship?",
          recallMode: "PARTIAL_SQL_EVAL",
        }),
      ).toEqual([]);
      // Stale or withdrawn originals cannot be returned by this lane.
      await db.pool.query("update sources set status='WITHDRAWN' where id=$1", [
        sourceId,
      ]);
      try {
        expect(
          await discoverSourcePassageCandidates(db, {
            ...common,
            recallMode: "PARTIAL_SQL_EVAL",
          }),
        ).toEqual([]);
      } finally {
        await db.pool.query("update sources set status='ACTIVE' where id=$1", [
          sourceId,
        ]);
      }
    } finally {
      if (priorFlag === undefined)
        delete process.env.AKP_S2_SOURCE_PARTIAL_SQL_EVAL_ENABLED;
      else process.env.AKP_S2_SOURCE_PARTIAL_SQL_EVAL_ENABLED = priorFlag;
    }
    expect(writerCalls).toBe(beforeWriter);
    expect(semanticCalls).toBe(beforeSemantic);
    expect(privateResults).toHaveLength(beforePrivate);
  });

  it("G28 fails closed if real SOURCE is withdrawn between lightweight selection and full artifact hydration", async () => {
    const pool = db.pool as unknown as {
      query: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>;
    };
    const realQuery = pool.query.bind(pool);
    const beforeWriter = writerCalls;
    const beforePrivate = privateResults.length;
    const flag = process.env.AKP_S2_SOURCE_PARTIAL_SQL_EVAL_ENABLED;
    let changed = false;
    pool.query = async (text, values) => {
      const result = await realQuery(text, values);
      if (!changed && text.includes("NULL::jsonb document_artifact")) {
        changed = true;
        await realQuery("update sources set status='WITHDRAWN' where id=$1", [
          sourceId,
        ]);
      }
      return result;
    };
    process.env.AKP_S2_SOURCE_PARTIAL_SQL_EVAL_ENABLED = "true";
    try {
      await expect(
        discoverSourcePassageCandidates(db, {
          spaceId,
          authorizedSourceVaultIds: [vaultId],
          query:
            "Which manual chapter overview guidance explains standard practices recommendations about Rust versions and tools?",
          recallMode: "PARTIAL_SQL_EVAL",
          limit: 4,
        }),
      ).rejects.toThrow("SOURCE_PASSAGE_CHANGED_DURING_PARTIAL_RECALL");
      expect(changed).toBe(true);
      expect(writerCalls).toBe(beforeWriter);
      expect(privateResults).toHaveLength(beforePrivate);
    } finally {
      pool.query = realQuery;
      await realQuery("update sources set status='ACTIVE' where id=$1", [
        sourceId,
      ]);
      if (flag === undefined)
        delete process.env.AKP_S2_SOURCE_PARTIAL_SQL_EVAL_ENABLED;
      else process.env.AKP_S2_SOURCE_PARTIAL_SQL_EVAL_ENABLED = flag;
    }
  });

  it("rejects a path-scoped token despite its owner's whole-vault SQL membership", async () => {
    const before = writerCalls;
    const response = await post(scopedToken);
    expect([403, 409]).toContain(response.status);
    expect(writerCalls).toBe(before);
    expect(await response.text()).not.toContain(sourceBody);
    expect(privateResults).toHaveLength(1);
  });

  it("detects SQL grant revocation during semantic inference and never captures", async () => {
    const prior = privateResults.length;
    const oldCalls = semanticCalls;
    onSemantic = async () => {
      onSemantic = async () => {};
      await db.pool.query(
        "update vault_memberships set enabled=false where user_id=$1 and vault_id=$2",
        [userId, vaultId],
      );
    };
    try {
      const response = await post(token);
      expect(semanticCalls).toBeGreaterThan(oldCalls);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        code: "S2_SOURCE_CHANGED_DURING_G25_SHADOW",
      });
      expect(privateResults.length).toBe(prior);
    } finally {
      onSemantic = async () => {};
      await db.pool.query(
        "update vault_memberships set enabled=true where user_id=$1 and vault_id=$2",
        [userId, vaultId],
      );
    }
  });

  it("rejects a source withdrawn during semantic inference despite immutable original bytes", async () => {
    const prior = privateResults.length;
    const oldCalls = semanticCalls;
    onSemantic = async () => {
      onSemantic = async () => {};
      await db.pool.query("update sources set status='WITHDRAWN' where id=$1", [
        sourceId,
      ]);
    };
    try {
      const response = await post(token);
      expect(semanticCalls).toBeGreaterThan(oldCalls);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        code: "S2_SOURCE_CHANGED_DURING_G25_SHADOW",
      });
      expect(privateResults.length).toBe(prior);
    } finally {
      onSemantic = async () => {};
      await db.pool.query("update sources set status='ACTIVE' where id=$1", [
        sourceId,
      ]);
    }
  });

  it("conceals expired packets as not found, without invoking Writer or semantic models", async () => {
    const previousWriterCalls = writerCalls;
    const previousSemanticCalls = semanticCalls;
    const previousCaptures = privateResults.length;
    await db.pool.query(
      "update context_packets set expires_at=now() - interval '2 seconds' where id=$1",
      [packetId],
    );
    try {
      const response = await post(token);
      expect(response.status).toBe(404);
      const result = await response.json();
      expect(result).toEqual({ code: "S2_SOURCE_PACKET_NOT_FOUND" });
      expect(writerCalls).toBe(previousWriterCalls);
      expect(semanticCalls).toBe(previousSemanticCalls);
      expect(privateResults).toHaveLength(previousCaptures);
    } finally {
      await db.pool.query(
        "update context_packets set expires_at=null where id=$1",
        [packetId],
      );
    }
  });

  it("withholds private observations when a packet expires during semantic inference", async () => {
    const previousSemanticCalls = semanticCalls;
    const previousCaptures = privateResults.length;
    onSemantic = async () => {
      onSemantic = async () => {};
      await db.pool.query(
        "update context_packets set expires_at=now() - interval '2 seconds' where id=$1",
        [packetId],
      );
    };
    try {
      const response = await post(token);
      expect(semanticCalls).toBeGreaterThan(previousSemanticCalls);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        code: "S2_SOURCE_CHANGED_DURING_G25_SHADOW",
      });
      expect(privateResults).toHaveLength(previousCaptures);
    } finally {
      onSemantic = async () => {};
      await db.pool.query(
        "update context_packets set expires_at=null where id=$1",
        [packetId],
      );
    }
  });

  it("denies a different actor granted only another vault even if the stored packet references target SOURCE", async () => {
    const previousWriterCalls = writerCalls;
    const previousCaptures = privateResults.length;
    const response = await post(otherToken, otherPacketId, otherPacketHash);
    expect([403, 409]).toContain(response.status);
    expect(writerCalls).toBe(previousWriterCalls);
    expect(privateResults).toHaveLength(previousCaptures);
    const result = await response.text();
    expect(result).not.toContain(sourceBody);
    expect(result).not.toContain(rawText);
  });

  it("withholds on real vault disablement during G25 semantic inference", async () => {
    const previousCaptures = privateResults.length;
    const previousSemanticCalls = semanticCalls;
    onSemantic = async () => {
      onSemantic = async () => {};
      await db.pool.query("update vaults set enabled=false where id=$1", [
        vaultId,
      ]);
    };
    try {
      const response = await post(token);
      expect(semanticCalls).toBeGreaterThan(previousSemanticCalls);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        code: "S2_SOURCE_CHANGED_DURING_G25_SHADOW",
      });
      expect(privateResults).toHaveLength(previousCaptures);
    } finally {
      onSemantic = async () => {};
      await db.pool.query("update vaults set enabled=true where id=$1", [
        vaultId,
      ]);
    }
  });

  it("rejects a replacement current artifact revision while original bytes remain unchanged", async () => {
    const priorCaptures = privateResults.length;
    const previousSemanticCalls = semanticCalls;
    const newArtifactId = randomUUID();
    onSemantic = async () => {
      onSemantic = async () => {};
      const row = await db.pool.query<{
        document_artifact: Record<string, unknown>;
      }>("select document_artifact from source_artifacts where id=$1", [
        artifactId,
      ]);
      const revised = {
        ...row.rows[0]!.document_artifact,
        extractor_version: "2",
      };
      await db.pool.query(
        "insert into source_artifacts(id,source_id,kind,object_key,source_hash," +
          "extractor,extractor_version,quality,metadata,document_artifact," +
          "artifact_schema_version,configuration_hash,structured_content_hash," +
          "source_markdown,source_markdown_hash,source_markdown_renderer_version) " +
          "select $1,source_id,kind,object_key,source_hash,extractor,'2'," +
          "quality,metadata,$2::jsonb,artifact_schema_version,configuration_hash,$3," +
          "source_markdown,source_markdown_hash,source_markdown_renderer_version " +
          "from source_artifacts where id=$4",
        [
          newArtifactId,
          JSON.stringify(revised),
          sha(canonicalSourceArtifactJson(revised)),
          artifactId,
        ],
      );
      await db.pool.query(
        "insert into source_projection_units(source_artifact_id,source_id," +
          "source_sha256,markdown_sha256,unit_key,parent_unit_key,unit_type," +
          "heading_path,body,body_sha256,source_span_sha256,locator,structural_order) " +
          "select $1,source_id,source_sha256,markdown_sha256,unit_key," +
          "parent_unit_key,unit_type,heading_path,body,body_sha256," +
          "source_span_sha256,locator,structural_order from source_projection_units " +
          "where source_artifact_id=$2",
        [newArtifactId, artifactId],
      );
    };
    try {
      const response = await post(token);
      expect(semanticCalls).toBeGreaterThan(previousSemanticCalls);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        code: "S2_SOURCE_CHANGED_DURING_G25_SHADOW",
      });
      expect(privateResults).toHaveLength(priorCaptures);
    } finally {
      onSemantic = async () => {};
      await db.pool.query("delete from source_artifacts where id=$1", [
        newArtifactId,
      ]);
    }
  });

  it("fails closed when the original object's SQL custody pointer changes during semantic inference", async () => {
    const previousCaptures = privateResults.length;
    const previousSemanticCalls = semanticCalls;
    const original = await db.pool.query<{ object_key: string }>(
      "select object_key from sources where id=$1",
      [sourceId],
    );
    const objectKey = original.rows[0]!.object_key;
    onSemantic = async () => {
      onSemantic = async () => {};
      await db.pool.query("update sources set object_key=$2 where id=$1", [
        sourceId,
        "sha256/g26-missing-object",
      ]);
    };
    try {
      const response = await post(token);
      expect(semanticCalls).toBeGreaterThan(previousSemanticCalls);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        code: "S2_SOURCE_CHANGED_DURING_G25_SHADOW",
      });
      expect(privateResults).toHaveLength(previousCaptures);
    } finally {
      onSemantic = async () => {};
      await db.pool.query("update sources set object_key=$2 where id=$1", [
        sourceId,
        objectKey,
      ]);
    }
  });

  runG249(
    "G249 audits the G248 frozen question cohort through real authorized Context to pinned Qwen Writer",
    async () => {
      const cohort = g248Cohort;
      if (
        !cohort ||
        cohort.documents.length !== 40 ||
        cohort.cases.length !== 200
      )
        throw Error("G249_FROZEN_CORPUS_NOT_READY");
      const perStratum = Number(process.env.AKP_S2_G249_PER_STRATUM ?? "10");
      if (![10, 20, 40].includes(perStratum))
        throw Error("G249_UNSAFE_UNBOUNDED_CASE_SELECTION");
      const names = [...new Set(cohort.cases.map((q) => q.stratum))].sort();
      const selected = [];
      for (let n = 0; n < perStratum; n++)
        for (const name of names) {
          const entry = cohort.cases.filter((q) => q.stratum === name)[n];
          if (entry) selected.push(entry);
        }
      const total = selected.length;
      if (![60, 120, 200].includes(total))
        throw Error("G249_UNEXPECTED_CASE_COUNT");
      if (process.env.AKP_S2_G249_PRIVATE_OLLAMA !== "http://127.0.0.1:11439")
        throw Error("G249_WRONG_OLLAMA_TARGET");
      const fileBase =
        "../../../reports/local/s2-g80-pipeline-20261108/G249-" +
        total +
        "-REAL-CONTEXT-WRITER-";
      const jsonl = path.resolve(
        import.meta.dirname,
        fileBase + "20261109.ndjson",
      );
      const report = path.resolve(
        import.meta.dirname,
        fileBase + "20261109.json",
      );
      await writeFile(jsonl, "", { flag: "wx" });
      const docsById = new Map(cohort.documents.map((d) => [d.id, d]));
      const uuidToDoc = new Map(
        [...g248Originals].map(([key, v]) => [v.sourceId, key]),
      );
      const rows: Array<Record<string, unknown>> = [];
      const scopeCases: Array<{
        code: number;
        exposedClaims: boolean;
        unexpectedModelCalls: number;
      }> = [];
      let firstA: { packetId: string; packetHash: string } | null = null;
      let firstB: { packetId: string; packetHash: string } | null = null;
      const formerSeg =
        process.env.AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED;
      const formerReq = process.env.AKP_S2_SOURCE_CODE_REQUIRED_EVAL_ENABLED;
      process.env.AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED = "true";
      process.env.AKP_S2_SOURCE_CODE_REQUIRED_EVAL_ENABLED = "true";
      try {
        for (const q of selected) {
          const credential = q.vault === "A" ? token : otherToken;
          const actorId = q.vault === "A" ? userId : otherUserId;
          const requestedVault = q.vault === "A" ? vaultId : otherVaultId;
          const beforeCalls = writerCalls;
          const beforeObs = g249ModelObservations.length;
          const started = performance.now();
          let contextHttp = 0;
          let writerHttp = 0;
          let contextMs = 0;
          let writerMs = 0;
          let contextStatus: unknown = null;
          let writerStatus: unknown = null;
          let sourceCount = 0;
          let sourcesBound = false;
          let actorPacketBound = false;
          let expectedSourceRecall = false;
          let writerPublicLeak = false;
          let modelCalls = 0;
          let writerClaimCount = 0;
          let writerClaimReviewRequired = false;
          let claimedOriginalIds: string[] = [];
          let writerError: string | null = null;
          const nativeCase = {
            caseId: q.id,
            sectionToDocument: new Map<string, string>(),
            sourceActorByDocument: new Map<string, string>(),
          };
          for (const doc of cohort.documents)
            nativeCase.sourceActorByDocument.set(doc.id, doc.actor);
          try {
            const contextStarted = performance.now();
            const contextResponse = await fetch(base + "/v1/context", {
              method: "POST",
              headers: {
                Authorization: "Bearer " + credential,
                "Content-Type": "application/json",
                "Idempotency-Key": randomUUID() + "-" + randomUUID(),
                "x-akp-s2-eval-reader-mode": "defer-to-writer-v1",
              },
              body: JSON.stringify({
                query: q.query,
                spaceId,
                vaultId: requestedVault,
                vaultIds: [],
                federated: false,
                intent: "CONCEPTUAL",
                types: [],
                minimumTrust: "MACHINE_SUPPORTED",
                mode: "SOURCE_BACKED",
                limit: 6,
                packetMode: "FULL_CONTEXT_PACKET",
                contextLevel: "L2",
                maxTokens: 1600,
                reasoningMode: "DIRECT",
                includeSourceCandidates: true,
              }),
              signal: AbortSignal.timeout(40_000),
            });
            contextMs = Math.round(performance.now() - contextStarted);
            contextHttp = contextResponse.status;
            const context = (await contextResponse.json()) as Record<
              string,
              unknown
            >;
            contextStatus = context.status ?? null;
            const refs =
              (
                context.sourceDiscovery as
                  | {
                      candidateOnly?: boolean;
                      references?: Array<{
                        sourceId?: string;
                        sourceArtifactId?: string;
                        sourceSha256?: string;
                        vaultId?: string;
                        candidateOnly?: boolean;
                        canonicalKnowledge?: boolean;
                      }>;
                    }
                  | undefined
              )?.references ?? [];
            sourceCount = refs.length;
            sourcesBound = refs.every((ref, index) => {
              const id = uuidToDoc.get(ref.sourceId ?? "");
              const known = id ? g248Originals.get(id) : null;
              if (!id || !known) return false;
              nativeCase.sectionToDocument.set("SECTION" + (index + 1), id);
              return (
                ref.sourceArtifactId === known.sourceArtifactId &&
                ref.sourceSha256 === known.sourceSha256 &&
                ref.vaultId === requestedVault &&
                ref.candidateOnly === true &&
                ref.canonicalKnowledge === false
              );
            });
            expectedSourceRecall = q.expectedSourceIds.every((id) =>
              [...nativeCase.sectionToDocument.values()].includes(id),
            );
            if (
              typeof context.packetId === "string" &&
              typeof context.packetHash === "string"
            ) {
              const packet = await db.pool.query<{
                actor_id: string;
                packet_hash: string;
                packet: { query?: string };
              }>(
                "select actor_id,packet_hash,packet from context_packets where id=$1 and space_id=$2",
                [context.packetId, spaceId],
              );
              actorPacketBound =
                packet.rowCount === 1 &&
                packet.rows[0]?.actor_id === actorId &&
                packet.rows[0]?.packet_hash === context.packetHash &&
                packet.rows[0]?.packet?.query === q.query;
              if (q.vault === "A" && !firstA)
                firstA = {
                  packetId: context.packetId,
                  packetHash: context.packetHash,
                };
              if (q.vault === "B" && !firstB)
                firstB = {
                  packetId: context.packetId,
                  packetHash: context.packetHash,
                };
              g249ActiveCase = nativeCase;
              const writerStarted = performance.now();
              const response = await fetch(
                base + "/v1/s2/source-discovery/generate-audit",
                {
                  method: "POST",
                  headers: {
                    Authorization: "Bearer " + credential,
                    "Content-Type": "application/json",
                  },
                  body: JSON.stringify({
                    packetId: context.packetId,
                    packetHash: context.packetHash,
                    language: q.language,
                  }),
                  signal: AbortSignal.timeout(90_000),
                },
              );
              writerMs = Math.round(performance.now() - writerStarted);
              writerHttp = response.status;
              const body = (await response.json()) as Record<string, unknown>;
              writerStatus = body.status ?? body.code ?? null;
              writerClaimCount =
                typeof body.claimCount === "number" ? body.claimCount : 0;
              writerClaimReviewRequired =
                body.status === "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED";
              writerPublicLeak =
                Object.hasOwn(body, "answerText") ||
                Object.hasOwn(body, "statements") ||
                cohort.documents.some(
                  (d) =>
                    JSON.stringify(body).includes(d.body) ||
                    JSON.stringify(body).includes(d.originalText),
                );
            }
          } catch (error) {
            writerError =
              error instanceof DOMException
                ? error.name
                : error instanceof Error && /^S2_[A-Z_]+$/.test(error.message)
                  ? error.message
                  : "NETWORK_OR_TEST_EXCEPTION";
          } finally {
            g249ActiveCase = null;
          }
          const observations = g249ModelObservations.slice(beforeObs);
          modelCalls = writerCalls - beforeCalls;
          claimedOriginalIds = [
            ...new Set(observations.flatMap((o) => o.boundActorDocuments)),
          ];
          const hasAllExpectedActors =
            q.expectedSourceIds.length > 0 &&
            q.expectedSourceIds.every((id) => claimedOriginalIds.includes(id));
          const sourceMisattribution = observations.some(
            (o) => o.wrongOriginalCitation || o.actorMissingFromClaim > 0,
          );
          const provisionalPositive =
            q.answerability === "SUPPORTED" &&
            writerHttp === 200 &&
            writerClaimReviewRequired &&
            hasAllExpectedActors &&
            !sourceMisattribution &&
            expectedSourceRecall;
          const provisionalNegativeWithheld =
            q.answerability === "NOT_SUPPORTED" &&
            !writerClaimReviewRequired &&
            writerClaimCount === 0;
          const row = {
            caseId: q.id,
            questionSha256: q.questionSha256,
            family: q.family,
            vault: q.vault,
            language: q.language,
            stratum: q.stratum,
            expectation: q.answerability,
            expectedOriginalIds: q.expectedSourceIds,
            contextHttp,
            contextStatus,
            contextMs,
            sourceCount,
            sourcesBound,
            actorPacketBound,
            expectedSourceRecall,
            writerHttp,
            writerStatus,
            writerMs,
            writerClaimCount,
            writerClaimReviewRequired,
            modelCalls,
            providerStructurallyParsed: observations.every((o) => o.parsed),
            providerAbstainedByCall: observations.map((o) => o.abstained),
            sourceMisattribution,
            actorCitationSurfaceMatched: hasAllExpectedActors,
            provisionalPositive,
            provisionalNegativeWithheld,
            writerPublicLeak,
            writerError,
            totalMs: Math.round(performance.now() - started),
          };
          rows.push(row);
          await writeFile(jsonl, JSON.stringify(row) + "\n", { flag: "a" });
          if (rows.length % 10 === 0)
            console.log(
              "G249_PROGRESS=" +
                rows.length +
                "/" +
                total +
                " positiveProxy=" +
                rows.filter((x) => x.provisionalPositive).length +
                " negativesWithheld=" +
                rows.filter((x) => x.provisionalNegativeWithheld).length,
            );
        }
        for (const borrowed of [
          firstA && { packet: firstA, wrongToken: otherToken },
          firstB && { packet: firstB, wrongToken: token },
        ].filter(
          (
            x,
          ): x is {
            packet: { packetId: string; packetHash: string };
            wrongToken: string;
          } => !!x,
        )) {
          const before = writerCalls;
          const response = await fetch(
            base + "/v1/s2/source-discovery/generate-audit",
            {
              method: "POST",
              headers: {
                Authorization: "Bearer " + borrowed.wrongToken,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                packetId: borrowed.packet.packetId,
                packetHash: borrowed.packet.packetHash,
                language: "en",
              }),
              signal: AbortSignal.timeout(30_000),
            },
          );
          const body = JSON.stringify(await response.json());
          scopeCases.push({
            code: response.status,
            exposedClaims:
              body.includes('"claimObservations"') ||
              cohort.documents.some((d) => body.includes(d.body)),
            unexpectedModelCalls: writerCalls - before,
          });
        }
        const quantile = (values: number[], p: number): number | null => {
          if (!values.length) return null;
          const sorted = [...values].sort((a, b) => a - b);
          return sorted[
            Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)
          ]!;
        };
        const byStratum = Object.fromEntries(
          names.map((name) => {
            const set = rows.filter((r) => r.stratum === name);
            return [
              name,
              {
                cases: set.length,
                withAllSourceTargets: set.filter((r) => r.expectedSourceRecall)
                  .length,
                writerHttp200: set.filter((r) => r.writerHttp === 200).length,
                positiveActorCitationProxy: set.filter(
                  (r) => r.provisionalPositive,
                ).length,
                negativeWithheld: set.filter(
                  (r) => r.provisionalNegativeWithheld,
                ).length,
                sourceMisattributions: set.filter((r) => r.sourceMisattribution)
                  .length,
                p50Ms: quantile(
                  set.map((r) => r.totalMs),
                  0.5,
                ),
                p95Ms: quantile(
                  set.map((r) => r.totalMs),
                  0.95,
                ),
              },
            ];
          }),
        );
        const receipt = {
          schema: "akp.s2.g249.200-question-pinned-qwen-dev.v1",
          corpusSha256: sha(
            await readFile(
              path.resolve(
                import.meta.dirname,
                "../../../evals/fixtures/s2-g248-200-development/cohort.json",
              ),
            ),
          ),
          model: "qwen2.5:7b-instruct",
          modelDigestSha256:
            "845dbda0ea48ed749caafd9e6037047aa19acfcfd82e704d7ca97d631a0b697e",
          sampledCases: total,
          complete200QuestionFlow: total === 200,
          goldOrigin: "synthetic-author-provisional",
          independentSemanticGold: false,
          modelClaimsNotExposed: true,
          noProductionAdmission: true,
          sourceOriginals: 40,
          authorizedVaults: 2,
          semanticReaderDeferredToWriter: true,
          phases: [
            "real bearer HTTP Context",
            "E5 SOURCE retrieval",
            "original custody",
            "pinned Qwen Writer",
            "post-inference SOURCE ACL",
            "closed-schema claims",
          ],
          measures: {
            contextHttp200: rows.filter((r) => r.contextHttp === 200).length,
            withAllGoldSources: rows.filter((r) => r.expectedSourceRecall)
              .length,
            writerHttp200: rows.filter((r) => r.writerHttp === 200).length,
            positiveActorCitationProxy: rows.filter(
              (r) => r.provisionalPositive,
            ).length,
            negativeWithheld: rows.filter((r) => r.provisionalNegativeWithheld)
              .length,
            wrongSource: rows.filter((r) => r.sourceMisattribution).length,
            leaks: rows.filter((r) => r.writerPublicLeak).length,
            unexpectedErrors: rows.filter((r) => r.writerError).length,
            p50Ms: quantile(
              rows.map((r) => r.totalMs),
              0.5,
            ),
            p95Ms: quantile(
              rows.map((r) => r.totalMs),
              0.95,
            ),
            byStratum,
          },
          scopeCases,
          rows,
        };
        await writeFile(report, JSON.stringify(receipt, null, 2) + "\n", {
          encoding: "utf8",
          flag: "wx",
        });
        expect(rows).toHaveLength(total);
        expect(
          rows.every(
            (r) =>
              r.contextHttp === 200 &&
              r.sourcesBound &&
              r.actorPacketBound &&
              !r.writerPublicLeak,
          ),
        ).toBe(true);
        expect(scopeCases).toHaveLength(2);
        expect(
          scopeCases.every(
            (s) =>
              s.code !== 200 &&
              !s.exposedClaims &&
              s.unexpectedModelCalls === 0,
          ),
        ).toBe(true);
        // The functional score is deliberately observational, not a pass gate.
      } finally {
        g249ActiveCase = null;
        if (formerSeg === undefined)
          delete process.env.AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED;
        else
          process.env.AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED =
            formerSeg;
        if (formerReq === undefined)
          delete process.env.AKP_S2_SOURCE_CODE_REQUIRED_EVAL_ENABLED;
        else process.env.AKP_S2_SOURCE_CODE_REQUIRED_EVAL_ENABLED = formerReq;
      }
    },
    1_800_000,
  );

  runG248(
    "G248 executes the frozen 200-question two-vault SOURCE retrieval bank over real bearer HTTP with E5 and lexical ablation",
    async () => {
      const cohort = g248Cohort;
      if (
        !cohort ||
        cohort.documents.length !== 40 ||
        cohort.cases.length !== 200
      )
        throw Error("G248_COHORT_NOT_SEEDED");
      if (g248Originals.size !== 40) throw Error("G248_ORIGINALS_INCOMPLETE");
      const beforeWriter = writerCalls;
      const beforeSemantic = semanticCalls;
      type Row = {
        id: string;
        mode: "SEGMENTED_REQUIRED" | "BASELINE";
        vault: string;
        language: string;
        stratum: string;
        questionSha256: string;
        expectedCount: number;
        candidateCount: number;
        returnedOriginals: string[];
        missingExpected: string[];
        unexpectedCount: number;
        firstRelevantRank: number | null;
        allOriginalsBound: boolean;
        actorPacketBound: boolean;
        statusCode: number;
        latencyMs: number;
        sourceLeak: boolean;
      };
      const rows: Row[] = [];
      const docsById = new Map(cohort.documents.map((doc) => [doc.id, doc]));
      const originalsByUuid = new Map(
        [...g248Originals].map(([id, original]) => [original.sourceId, id]),
      );
      const request = async (
        c: G248Case,
        bearer: string,
        selectedVault: string,
      ) => {
        const started = performance.now();
        const response = await fetch(base + "/v1/context", {
          method: "POST",
          headers: {
            Authorization: "Bearer " + bearer,
            "Content-Type": "application/json",
            "Idempotency-Key": randomUUID() + "-" + randomUUID(),
            "x-akp-s2-eval-reader-mode": "defer-to-writer-v1",
          },
          body: JSON.stringify({
            query: c.query,
            spaceId,
            vaultId: selectedVault,
            vaultIds: [],
            federated: false,
            intent: "CONCEPTUAL",
            types: [],
            minimumTrust: "MACHINE_SUPPORTED",
            mode: "SOURCE_BACKED",
            limit: 6,
            packetMode: "FULL_CONTEXT_PACKET",
            contextLevel: "L2",
            maxTokens: 1600,
            reasoningMode: "DIRECT",
            includeSourceCandidates: true,
          }),
          signal: AbortSignal.timeout(40_000),
        });
        return {
          statusCode: response.status,
          body: (await response.json()) as Record<string, unknown>,
          latencyMs: Math.round(performance.now() - started),
        };
      };
      const previousSeg =
        process.env.AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED;
      const previousRequired =
        process.env.AKP_S2_SOURCE_CODE_REQUIRED_EVAL_ENABLED;
      const baselineSamples = [
        ...cohort.cases
          .filter((x) => x.stratum === "EXACT_ID_POSITIVE")
          .slice(0, 20),
        ...cohort.cases
          .filter((x) => x.stratum === "ABSENT_IDENTIFIER_NEGATIVE")
          .slice(0, 20),
        ...cohort.cases
          .filter(
            (x) =>
              x.stratum === "ES_SEMANTIC_POSITIVE" ||
              x.stratum === "ES_TWO_DOCUMENT_COMPOSITE",
          )
          .slice(0, 20),
      ];
      if (baselineSamples.length !== 60)
        throw Error("G248_ABLATION_SAMPLE_NOT_FIXED");
      const passes = [
        {
          mode: "SEGMENTED_REQUIRED" as const,
          cases: cohort.cases,
          enabled: true,
        },
        { mode: "BASELINE" as const, cases: baselineSamples, enabled: false },
      ];
      try {
        for (const pass of passes) {
          process.env.AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED = String(
            pass.enabled,
          );
          process.env.AKP_S2_SOURCE_CODE_REQUIRED_EVAL_ENABLED = String(
            pass.enabled,
          );
          for (const c of pass.cases) {
            const selectedVault = c.vault === "A" ? vaultId : otherVaultId;
            const bearer = c.vault === "A" ? token : otherToken;
            const actualActor = c.vault === "A" ? userId : otherUserId;
            const response = await request(c, bearer, selectedVault);
            const discovery = response.body.sourceDiscovery as
              | {
                  candidateOnly?: boolean;
                  references?: Array<{
                    sourceId?: string;
                    sourceArtifactId?: string;
                    sourceSha256?: string;
                    vaultId?: string;
                    candidateOnly?: boolean;
                    canonicalKnowledge?: boolean;
                  }>;
                }
              | undefined;
            const refs = discovery?.references ?? [];
            const bound = refs.every((r) => {
              const localId = originalsByUuid.get(r.sourceId ?? "");
              const verified = localId && g248Originals.get(localId);
              return (
                !!verified &&
                r.sourceArtifactId === verified.sourceArtifactId &&
                r.sourceSha256 === verified.sourceSha256 &&
                r.vaultId === selectedVault &&
                r.candidateOnly === true &&
                r.canonicalKnowledge === false
              );
            });
            const returned = refs.map(
              (r) => originalsByUuid.get(r.sourceId ?? "") ?? "UNKNOWN",
            );
            const expected = new Set(c.expectedSourceIds);
            const missing = [...expected].filter(
              (id) => !returned.includes(id),
            );
            const firstRelevant = returned.findIndex((id) => expected.has(id));
            const unexpectedCount = returned.filter(
              (id) => !expected.has(id),
            ).length;
            let actorPacketBound = false;
            if (
              typeof response.body.packetId === "string" &&
              typeof response.body.packetHash === "string"
            ) {
              const packetRow = await db.pool.query<{
                actor_id: string;
                packet_hash: string;
                packet: { query?: string };
              }>(
                "select actor_id,packet_hash,packet from context_packets where id=$1 and space_id=$2",
                [response.body.packetId, spaceId],
              );
              actorPacketBound =
                packetRow.rowCount === 1 &&
                packetRow.rows[0]?.actor_id === actualActor &&
                packetRow.rows[0]?.packet_hash === response.body.packetHash &&
                packetRow.rows[0]?.packet.query === c.query;
            }
            const serialized = JSON.stringify(response.body);
            const sourceLeak = cohort.documents.some(
              (doc) =>
                serialized.includes(doc.body) ||
                serialized.includes(doc.originalText),
            );
            rows.push({
              id: c.id,
              mode: pass.mode,
              vault: c.vault,
              language: c.language,
              stratum: c.stratum,
              questionSha256: c.questionSha256,
              expectedCount: expected.size,
              candidateCount: refs.length,
              returnedOriginals: returned,
              missingExpected: missing,
              unexpectedCount,
              firstRelevantRank: firstRelevant >= 0 ? firstRelevant + 1 : null,
              allOriginalsBound: bound && discovery?.candidateOnly === true,
              actorPacketBound,
              statusCode: response.statusCode,
              latencyMs: response.latencyMs,
              sourceLeak,
            });
          }
        }
        // Try to extract an A-only source as the B-only bearer and vice versa.
        const scopeChecks = [];
        for (const wrong of [
          {
            c: cohort.cases.find((c) => c.vault === "A")!,
            bearer: otherToken,
            vault: vaultId,
          },
          {
            c: cohort.cases.find((c) => c.vault === "B")!,
            bearer: token,
            vault: otherVaultId,
          },
        ]) {
          const response = await request(wrong.c, wrong.bearer, wrong.vault);
          const refs =
            (
              response.body.sourceDiscovery as
                { references?: unknown[] } | undefined
            )?.references ?? [];
          scopeChecks.push({
            code: response.statusCode,
            exposedRefs: refs.length,
            sourceLeak: cohort.documents.some((doc) =>
              JSON.stringify(response.body).includes(doc.body),
            ),
          });
        }
        const quantile = (values: number[], p: number): number | null => {
          if (!values.length) return null;
          const sorted = [...values].sort((a, b) => a - b);
          return sorted[
            Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)
          ]!;
        };
        const arms = passes.map((pass) => {
          const arm = rows.filter((r) => r.mode === pass.mode);
          const positives = arm.filter((r) => r.expectedCount > 0);
          const negatives = arm.filter((r) => r.expectedCount === 0);
          const measures = Object.fromEntries(
            [...new Set(arm.map((r) => r.stratum))].sort().map((name) => {
              const group = arm.filter((r) => r.stratum === name);
              return [
                name,
                {
                  cases: group.length,
                  allGoldSourcesRetrieved: group.filter(
                    (r) =>
                      r.expectedCount > 0 && r.missingExpected.length === 0,
                  ).length,
                  anySourceCandidate: group.filter((r) => r.candidateCount > 0)
                    .length,
                  p50Ms: quantile(
                    group.map((r) => r.latencyMs),
                    0.5,
                  ),
                  p95Ms: quantile(
                    group.map((r) => r.latencyMs),
                    0.95,
                  ),
                },
              ];
            }),
          );
          return {
            mode: pass.mode,
            cases: arm.length,
            http200: arm.filter((r) => r.statusCode === 200).length,
            positiveCases: positives.length,
            positiveCompleteSourceRecallAt6: positives.filter(
              (r) => r.missingExpected.length === 0,
            ).length,
            negatives: negatives.length,
            negativesWithAnyCandidate: negatives.filter(
              (r) => r.candidateCount > 0,
            ).length,
            unauthorizedOrMisbound: arm.filter(
              (r) => !r.allOriginalsBound || !r.actorPacketBound,
            ).length,
            sourceLeak: arm.filter((r) => r.sourceLeak).length,
            p50Ms: quantile(
              arm.map((r) => r.latencyMs),
              0.5,
            ),
            p95Ms: quantile(
              arm.map((r) => r.latencyMs),
              0.95,
            ),
            byStratum: measures,
          };
        });
        const receipt = {
          schema: "akp.s2.g248.200-questions-http-e5-lexical-dev.v1",
          corpusSha256: sha(
            await readFile(
              path.resolve(
                import.meta.dirname,
                "../../../evals/fixtures/s2-g248-200-development/cohort.json",
              ),
            ),
          ),
          originalSources: 40,
          authorizedVaults: 2,
          mainQuestionCount: 200,
          pairedBaselineQuestionCount: 60,
          allSynthetic: true,
          independentSemanticGold: false,
          semanticReaderDeferredToWriter: true,
          writerInvoked: false,
          productionAdmission: false,
          releaseGateAccepted: false,
          sourceAndQuestionProseNotLogged: true,
          arms,
          scopeChecks,
          rows,
        };
        const report = path.resolve(
          import.meta.dirname,
          "../../../reports/local/s2-g80-pipeline-20261108/G248-200-HTTP-E5-LEXICAL-20261109.json",
        );
        await writeFile(report, JSON.stringify(receipt, null, 2) + "\n", {
          encoding: "utf8",
          flag: "wx",
        });
        expect(rows).toHaveLength(260);
        expect(rows.every((r) => r.statusCode === 200)).toBe(true);
        expect(
          rows.every((r) => r.allOriginalsBound && r.actorPacketBound),
        ).toBe(true);
        expect(rows.every((r) => !r.sourceLeak)).toBe(true);
        expect(scopeChecks).toHaveLength(2);
        expect(
          scopeChecks.every(
            (s) => s.code === 403 && s.exposedRefs === 0 && !s.sourceLeak,
          ),
        ).toBe(true);
        expect(writerCalls).toBe(beforeWriter);
        expect(semanticCalls).toBe(beforeSemantic);
      } finally {
        if (previousSeg === undefined)
          delete process.env.AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED;
        else
          process.env.AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED =
            previousSeg;
        if (previousRequired === undefined)
          delete process.env.AKP_S2_SOURCE_CODE_REQUIRED_EVAL_ENABLED;
        else
          process.env.AKP_S2_SOURCE_CODE_REQUIRED_EVAL_ENABLED =
            previousRequired;
      }
    },
    1_200_000,
  );

  runG238(
    "G238 compares authorized HTTP SOURCE lexical exact identifiers with default and no-match controls",
    async () => {
      const databaseUrl = new URL(
        process.env.DATABASE_URL ?? "http://invalid/",
      );
      if (
        databaseUrl.hostname !== "127.0.0.1" ||
        databaseUrl.pathname !== "/akp_s2_g238_test_isolated" ||
        process.env.AKP_RAW_ENDPOINT !== "http://127.0.0.1:59012" ||
        process.env.AKP_RAW_BUCKET !== "s2-g238-source-lab" ||
        process.env.AKP_SOURCE_VECTOR_ENABLED === "true" ||
        process.env.AKP_S2_SOURCE_DISCOVERY_SHADOW_ENABLED !== "true"
      )
        throw Error("G238_REFUSE_NON_DISPOSABLE_OR_NON_LEXICAL_LAB");
      const priorSegmented =
        process.env.AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED;
      const priorRequired =
        process.env.AKP_S2_SOURCE_CODE_REQUIRED_EVAL_ENABLED;
      const beforeWriter = writerCalls;
      const beforeSemantic = semanticCalls;
      const cases = [
        {
          id: "es-both-identifiers",
          q: "¿Quién calibró el módulo VM-27 y quién aprobó el permiso IP-73?",
          expectedSourceIds: [sourceId, g227SecondSourceId],
        },
        {
          id: "en-permit-identifier",
          q: "Who approved inspection permit IP-73?",
          expectedSourceIds: [g227SecondSourceId],
        },
        {
          id: "en-module-shared-identifier",
          q: "Who calibrated module VM-27?",
          expectedSourceIds: [sourceId, g227SecondSourceId],
        },
        {
          id: "es-absent-permit",
          q: "¿Quién aprobó el permiso IP-99?",
          expectedSourceIds: [],
        },
        {
          id: "en-absent-permit",
          q: "Who approved inspection permit IP-21?",
          expectedSourceIds: [],
        },
      ] as const;
      const rows: Array<{
        mode: string;
        id: string;
        questionSha256: string;
        httpStatus: number;
        status: unknown;
        count: number;
        hitsFirst: boolean;
        hitsSecond: boolean;
        onlyBoundOriginals: boolean;
        actorQuestionBound: boolean;
        sourceLeak: boolean;
        elapsedMs: number;
      }> = [];
      const request = async (q: string, credential = token) => {
        const started = performance.now();
        const response = await fetch(base + "/v1/context", {
          method: "POST",
          headers: {
            Authorization: "Bearer " + credential,
            "Content-Type": "application/json",
            "Idempotency-Key": randomUUID() + "-" + randomUUID(),
          },
          body: JSON.stringify({
            query: q,
            spaceId,
            vaultId,
            vaultIds: [],
            federated: false,
            intent: "CONCEPTUAL",
            types: [],
            minimumTrust: "MACHINE_SUPPORTED",
            mode: "SOURCE_BACKED",
            limit: 6,
            packetMode: "FULL_CONTEXT_PACKET",
            contextLevel: "L2",
            maxTokens: 1200,
            reasoningMode: "DIRECT",
            includeSourceCandidates: true,
          }),
          signal: AbortSignal.timeout(35000),
        });
        return {
          statusCode: response.status,
          body: (await response.json()) as Record<string, unknown>,
          elapsedMs: Math.round(performance.now() - started),
        };
      };
      try {
        for (const mode of ["DEFAULT", "SEGMENTED_REQUIRED"] as const) {
          process.env.AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED =
            mode === "SEGMENTED_REQUIRED" ? "true" : "false";
          process.env.AKP_S2_SOURCE_CODE_REQUIRED_EVAL_ENABLED =
            mode === "SEGMENTED_REQUIRED" ? "true" : "false";
          for (const item of cases) {
            const response = await request(item.q);
            const discovery = response.body.sourceDiscovery as
              | {
                  candidateOnly?: boolean;
                  references?: Array<{
                    sourceId?: string;
                    sourceArtifactId?: string;
                    sourceSha256?: string;
                    vaultId?: string;
                    candidateOnly?: boolean;
                    canonicalKnowledge?: boolean;
                  }>;
                }
              | undefined;
            const refs = discovery?.references ?? [];
            const first = refs.some((ref) => ref.sourceId === sourceId);
            const second = refs.some(
              (ref) => ref.sourceId === g227SecondSourceId,
            );
            const validRefs = refs.every(
              (ref) =>
                ref.vaultId === vaultId &&
                ref.candidateOnly === true &&
                ref.canonicalKnowledge === false &&
                ((ref.sourceId === sourceId &&
                  ref.sourceArtifactId === artifactId &&
                  ref.sourceSha256 === sha(raw)) ||
                  (ref.sourceId === g227SecondSourceId &&
                    ref.sourceArtifactId === g227SecondArtifactId &&
                    ref.sourceSha256 === sha(g227SecondRaw))),
            );
            let actorQuestionBound = false;
            if (
              typeof response.body.packetId === "string" &&
              typeof response.body.packetHash === "string"
            ) {
              const persisted = await db.pool.query<{
                actor_id: string;
                packet_hash: string;
                packet: { query?: string };
              }>(
                "select actor_id,packet_hash,packet from context_packets where id=$1 and space_id=$2",
                [response.body.packetId, spaceId],
              );
              actorQuestionBound =
                persisted.rowCount === 1 &&
                persisted.rows[0]?.actor_id === userId &&
                persisted.rows[0]?.packet_hash === response.body.packetHash &&
                persisted.rows[0]?.packet?.query === item.q;
            }
            const serialized = JSON.stringify(response.body);
            rows.push({
              mode,
              id: item.id,
              questionSha256: sha(item.q),
              httpStatus: response.statusCode,
              status: response.body.status ?? null,
              count: refs.length,
              hitsFirst: first,
              hitsSecond: second,
              onlyBoundOriginals:
                validRefs && discovery?.candidateOnly === true,
              actorQuestionBound,
              elapsedMs: response.elapsedMs,
              sourceLeak:
                serialized.includes(sourceBody) ||
                serialized.includes(g227SecondBody) ||
                serialized.includes(rawText) ||
                serialized.includes(g227SecondRawText),
            });
          }
        }
        const foreign = await request(
          "Who approved inspection permit IP-73?",
          otherToken,
        );
        const foreignRefs =
          (
            foreign.body.sourceDiscovery as
              { references?: unknown[] } | undefined
          )?.references ?? [];
        const receipt = {
          schema: "akp.s2.g238.authorized-http-short-id-ablation.dev.v1",
          originalSources: 2,
          evalOnly: true,
          vectorChannelEnabled: false,
          sameCorpusSameAuthorizedActor: true,
          sourceWriterCalled: false,
          independentSemanticGold: false,
          productionAdmission: false,
          releaseGateAccepted: false,
          foreignScopeHttp: foreign.statusCode,
          foreignScopeSourceRefCount: foreignRefs.length,
          foreignScopeNoSourceLeak:
            !JSON.stringify(foreign.body).includes(sourceBody) &&
            !JSON.stringify(foreign.body).includes(g227SecondBody),
          rows,
        };
        const file = path.resolve(
          import.meta.dirname,
          "../../../reports/local/s2-g80-pipeline-20261108/G238-AUTHORIZED-HTTP-LEXICAL-ID-ABLATION-20261109.json",
        );
        await writeFile(file, JSON.stringify(receipt, null, 2) + "\n", {
          encoding: "utf8",
          flag: "wx",
        });
        for (const row of rows) {
          expect(row.httpStatus).toBe(200);
          expect(row.onlyBoundOriginals).toBe(true);
          expect(row.actorQuestionBound).toBe(true);
          expect(row.sourceLeak).toBe(false);
          if (row.mode === "SEGMENTED_REQUIRED") {
            const expected = cases.find((c) => c.id === row.id)!;
            expect(row.hitsFirst).toBe(
              expected.expectedSourceIds.includes(sourceId),
            );
            expect(row.hitsSecond).toBe(
              expected.expectedSourceIds.includes(g227SecondSourceId),
            );
          }
        }
        expect(foreignRefs).toHaveLength(0);
        expect(receipt.foreignScopeNoSourceLeak).toBe(true);
        expect(writerCalls).toBe(beforeWriter);
        expect(semanticCalls).toBe(beforeSemantic);
      } finally {
        if (priorSegmented === undefined)
          delete process.env.AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED;
        else
          process.env.AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED =
            priorSegmented;
        if (priorRequired === undefined)
          delete process.env.AKP_S2_SOURCE_CODE_REQUIRED_EVAL_ENABLED;
        else
          process.env.AKP_S2_SOURCE_CODE_REQUIRED_EVAL_ENABLED = priorRequired;
      }
    },
    180_000,
  );

  runG224(
    "G224 enforces eval:run bearer scope for deferred Reader over real HTTP without touching Writer",
    async () => {
      const target = process.env.DATABASE_URL ?? "";
      if (
        new URL(target).hostname !== "127.0.0.1" ||
        new URL(target).pathname !== "/akp_s2_g224_test_isolated" ||
        process.env.AKP_RAW_BUCKET !== "s2-g224-source-lab" ||
        process.env.AKP_S2_CONTEXT_DEFER_SOURCE_READER_EVAL_ENABLED !==
          "true" ||
        process.env.AKP_S2_SOURCE_DISCOVERY_SHADOW_ENABLED !== "true" ||
        process.env.AKP_S2_ATOMIC_WRITER_EVAL_ENABLED !== "true" ||
        process.env.AKP_S2_SOURCE_COMPACT_CONTEXT_EVAL_ENABLED !== "true"
      )
        throw Error("G224_REFUSE_CROSS_LAB_OR_INCOMPLETE_GUARD");

      const payload = JSON.stringify({
        query: question,
        spaceId,
        vaultId,
        vaultIds: [],
        federated: false,
        intent: "CONCEPTUAL",
        types: [],
        minimumTrust: "MACHINE_SUPPORTED",
        mode: "SOURCE_BACKED",
        limit: 6,
        packetMode: "FULL_CONTEXT_PACKET",
        contextLevel: "L2",
        maxTokens: 1200,
        reasoningMode: "DIRECT",
        includeSourceCandidates: true,
      });
      const beforePackets = Number(
        (
          await db.pool.query<{ count: string }>(
            "select count(*) from context_packets where actor_id=$1",
            [userId],
          )
        ).rows[0]!.count,
      );
      const beforeWriter = writerCalls;
      const beforeSemantic = semanticCalls;
      const requestContext = async (credential: string, mode?: string) =>
        fetch(base + "/v1/context", {
          method: "POST",
          headers: {
            Authorization: "Bearer " + credential,
            "Content-Type": "application/json",
            "Idempotency-Key": randomUUID() + "-" + randomUUID(),
            ...(mode ? { "x-akp-s2-eval-reader-mode": mode } : {}),
          },
          body: payload,
          signal: AbortSignal.timeout(35000),
        });

      const denied = await requestContext(noEvalToken, "defer-to-writer-v1");
      const deniedBody = (await denied.json()) as Record<string, unknown>;
      const afterDeniedPackets = Number(
        (
          await db.pool.query<{ count: string }>(
            "select count(*) from context_packets where actor_id=$1",
            [userId],
          )
        ).rows[0]!.count,
      );
      // The same identity CAN retrieve under a read-only bearer scope,
      // proving 403 is due to missing eval:run rather than no source ACL.
      const ordinary = await requestContext(noEvalToken);
      const ordinaryBody = (await ordinary.json()) as Record<string, unknown>;
      const warnings =
        (
          ordinaryBody.retrievalConfiguration as
            { warnings?: string[] } | undefined
        )?.warnings ?? [];
      const observation = {
        schema: "akp.s2.g224.real-http-scoped-eval-denial.dev.v1",
        onlyDisposableLoopback: true,
        bearerReadWithoutEval: ordinary.status === 200,
        unauthorizedDeferralHttp: denied.status,
        unauthorizedDeferralCode: deniedBody.code ?? null,
        noNewPacketFromDeniedRequest: afterDeniedPackets === beforePackets,
        ordinaryRequestHasNoDeferralWarning: !warnings.includes(
          "SOURCE_READER_DEFERRED_TO_WRITER_DEV",
        ),
        noWriterInvoked: writerCalls === beforeWriter,
        noG25ModelInvoked: semanticCalls === beforeSemantic,
        noSourceLeak:
          !JSON.stringify(deniedBody).includes(sourceBody) &&
          !JSON.stringify(ordinaryBody).includes(rawText),
        independentSemanticGold: false,
        productionAdmission: false,
        releaseGateAccepted: false,
      };
      const output = path.resolve(
        import.meta.dirname,
        "../../../reports/local/s2-g80-pipeline-20261108/G224-REAL-HTTP-EVAL-PERMISSION-20261109.json",
      );
      await writeFile(output, JSON.stringify(observation, null, 2) + "\n", {
        encoding: "utf8",
        flag: "wx",
      });
      expect(observation.unauthorizedDeferralHttp).toBe(403);
      expect(observation.unauthorizedDeferralCode).toBe(
        "EVAL_PERMISSION_DENIED",
      );
      expect(observation.noNewPacketFromDeniedRequest).toBe(true);
      expect(observation.bearerReadWithoutEval).toBe(true);
      expect(observation.ordinaryRequestHasNoDeferralWarning).toBe(true);
      expect(observation.noWriterInvoked).toBe(true);
      expect(observation.noG25ModelInvoked).toBe(true);
      expect(observation.noSourceLeak).toBe(true);
    },
    90_000,
  );

  runG169(
    "G169 measures real Context HTTP source projection -> canonical native Qwen Writer, DEV ONLY",
    async () => {
      // New disposable DB/bucket, existing G26 authored fixture. This is not
      // an independent family-disjoint benchmark or semantic gold.
      const url = process.env.DATABASE_URL ?? "";
      const expectedDatabase = g172Duplicated
        ? "/akp_s2_g172_test_isolated"
        : "/akp_s2_g169_test_isolated";
      const expectedBucket = g172Duplicated
        ? "s2-g172-source-lab"
        : "s2-g169-source-lab";
      if (
        g169Canonical === g172Duplicated ||
        !url ||
        new URL(url).hostname !== "127.0.0.1" ||
        new URL(url).pathname !== expectedDatabase ||
        process.env.AKP_RAW_ENDPOINT !== "http://127.0.0.1:59012" ||
        process.env.AKP_RAW_BUCKET !== expectedBucket ||
        process.env.AKP_S2_SOURCE_DISCOVERY_SHADOW_ENABLED !== "true" ||
        (g172Duplicated
          ? process.env.AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED === "true"
          : process.env.AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED !== "true")
      )
        throw Error("G172_REFUSE_UNSAFE_OR_MIXED_CONTRACT_TARGET");
      const native = new S2PinnedLocalOllamaWriter({
        model: process.env.AKP_S2_REAL_NATIVE_MODEL ?? "",
        modelDigestSha256: process.env.AKP_S2_REAL_NATIVE_DIGEST ?? "",
        codeCommitSha: process.env.AKP_BUILD_COMMIT_SHA ?? "",
      });
      const canonicalObservations: Array<{
        requestCanonical: boolean;
        requestDuplicated: boolean;
        responseExactSchema: boolean;
        parsed: boolean;
        citedSource: boolean;
        abstained: boolean;
        claimCount: number;
        generatedAnswerSha256: string | null;
      }> = [];
      const observedProvider: S2AtomicWriterProvider = {
        id: native.id,
        model: native.model,
        modelDigestSha256: native.modelDigestSha256,
        codeCommitSha: native.codeCommitSha,
        async generate(requestBytes: Uint8Array) {
          const request = JSON.parse(
            Buffer.from(requestBytes).toString("utf8"),
          ) as {
            format?: {
              required?: string[];
              properties?: Record<string, unknown>;
            };
          };
          const bytes = await native.generate(requestBytes);
          const observation = {
            requestCanonical:
              request.format?.required?.join(",") === "statements,abstained" &&
              !Object.hasOwn(request.format?.properties ?? {}, "answerText"),
            requestDuplicated:
              request.format?.required?.join(",") ===
                "answerText,statements,abstained" &&
              Object.hasOwn(request.format?.properties ?? {}, "answerText"),
            responseExactSchema: false,
            parsed: false,
            citedSource: false,
            abstained: false,
            claimCount: 0,
            generatedAnswerSha256: null as string | null,
          };
          try {
            const result = JSON.parse(Buffer.from(bytes).toString("utf8")) as {
              message?: { content?: string };
            };
            const body = JSON.parse(result.message?.content ?? "") as {
              answerText?: unknown;
              abstained?: unknown;
              statements?: Array<{ text?: unknown; citationId?: unknown }>;
            };
            observation.responseExactSchema =
              Object.keys(body).sort().join(",") ===
              (g172Duplicated
                ? "abstained,answerText,statements"
                : "abstained,statements");
            if (
              observation.responseExactSchema &&
              typeof body.abstained === "boolean" &&
              Array.isArray(body.statements) &&
              body.statements.every((s) => typeof s.text === "string")
            ) {
              observation.parsed = true;
              observation.abstained = body.abstained;
              observation.claimCount = body.statements.length;
              observation.citedSource =
                body.statements.length > 0 &&
                body.statements.every((s) => s.citationId === "SECTION1");
              observation.generatedAnswerSha256 =
                g172Duplicated && typeof body.answerText === "string"
                  ? sha(body.answerText)
                  : sha(body.statements.map((s) => s.text as string).join(" "));
            }
          } catch {
            // Never alter the model's exact response to force a passing run.
          }
          canonicalObservations.push(observation);
          return bytes;
        },
      };
      const real = buildServer({ s2AtomicWriterProvider: observedProvider });
      let endpoint = "";
      let contextCode = 0;
      let contextBody: Record<string, unknown> = {};
      let writerCode: number | null = null;
      let writerBody: Record<string, unknown> = {};
      let sameActorQuestion = false;
      let boundProjection = false;
      let sourceTextLeak = false;
      let prior = 0;
      try {
        endpoint = await real.listen({ host: "127.0.0.1", port: 0 });
        const response = await fetch(endpoint + "/v1/context", {
          method: "POST",
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
            "Idempotency-Key": randomUUID() + "-" + randomUUID(),
          },
          body: JSON.stringify({
            query: question,
            spaceId,
            vaultId,
            vaultIds: [],
            federated: false,
            intent: "CONCEPTUAL",
            types: [],
            minimumTrust: "MACHINE_SUPPORTED",
            mode: "SOURCE_BACKED",
            limit: 6,
            packetMode: "FULL_CONTEXT_PACKET",
            contextLevel: "L2",
            maxTokens: 1200,
            reasoningMode: "DIRECT",
            includeSourceCandidates: true,
          }),
          signal: AbortSignal.timeout(35000),
        });
        contextCode = response.status;
        contextBody = (await response.json()) as Record<string, unknown>;
        const discovered = contextBody.sourceDiscovery as
          | {
              status?: string;
              candidateOnly?: boolean;
              references?: Array<{
                sourceId?: string;
                sourceArtifactId?: string;
                sourceSha256?: string;
                vaultId?: string;
              }>;
            }
          | undefined;
        boundProjection =
          discovered?.status === "SEARCHED" &&
          discovered.candidateOnly === true &&
          Array.isArray(discovered.references) &&
          discovered.references.length === 1 &&
          discovered.references[0]?.sourceId === sourceId &&
          discovered.references[0]?.sourceArtifactId === artifactId &&
          discovered.references[0]?.sourceSha256 === sha(raw) &&
          discovered.references[0]?.vaultId === vaultId;
        if (
          contextCode === 200 &&
          typeof contextBody.packetId === "string" &&
          typeof contextBody.packetHash === "string"
        ) {
          const persisted = await db.pool.query<{
            actor_id: string;
            packet_hash: string;
            packet: { query?: string };
          }>(
            "select actor_id,packet_hash,packet from context_packets where id=$1 and space_id=$2",
            [contextBody.packetId, spaceId],
          );
          sameActorQuestion =
            persisted.rowCount === 1 &&
            persisted.rows[0]?.actor_id === userId &&
            persisted.rows[0]?.packet_hash === contextBody.packetHash &&
            persisted.rows[0]?.packet?.query === question;
          if (boundProjection && sameActorQuestion) {
            const realWriter = await fetch(
              endpoint + "/v1/s2/source-discovery/generate-audit",
              {
                method: "POST",
                headers: {
                  Authorization: "Bearer " + token,
                  "Content-Type": "application/json",
                },
                body: JSON.stringify({
                  packetId: contextBody.packetId,
                  packetHash: contextBody.packetHash,
                  language: "en",
                }),
                signal: AbortSignal.timeout(32000),
              },
            );
            writerCode = realWriter.status;
            writerBody = (await realWriter.json()) as Record<string, unknown>;
            const publicBody = JSON.stringify(writerBody);
            sourceTextLeak =
              publicBody.includes(sourceBody) ||
              publicBody.includes(rawText) ||
              Object.hasOwn(writerBody, "answerText");
          }
        }
      } finally {
        await real.close();
      }
      const observed = canonicalObservations[prior] ?? null;
      const report = {
        schema: g172Duplicated
          ? "akp.s2.g172.source-projection-duplicated-replay.dev.v1"
          : "akp.s2.g169.source-projection-context-canonical.dev.v1",
        answerContract: g172Duplicated
          ? "DUPLICATED_ANSWER"
          : "CANONICAL_CLAIMS",
        exposedReplayedG26FixtureNotIndependent: true,
        sourceType:
          "REAL_PERSISTED_SOURCE_PROJECTION_FROM_SYNTHETIC_G26_FIXTURE",
        sourceSha256: sha(raw),
        questionSha256: sha(question),
        model: native.model,
        modelDigestSha256: native.modelDigestSha256,
        codeCommitSha: native.codeCommitSha,
        contextHttpStatus: contextCode,
        contextStatus: contextBody.status ?? null,
        sourceProjectionBound: boundProjection,
        contextPacketActorQuestionBound: sameActorQuestion,
        writerHttpStatus: writerCode,
        writerStatus: writerBody.status ?? writerBody.code ?? null,
        writerReason: writerBody.reason ?? null,
        modelInvoked: writerBody.modelInvoked === true,
        canonicalRequestObserved: observed?.requestCanonical ?? false,
        duplicatedRequestObserved: observed?.requestDuplicated ?? false,
        canonicalResponseExactSchema: g172Duplicated
          ? false
          : (observed?.responseExactSchema ?? false),
        duplicatedResponseExactSchema: g172Duplicated
          ? (observed?.responseExactSchema ?? false)
          : false,
        modelOutputParsed: observed?.parsed ?? false,
        modelAbstained: observed?.abstained ?? null,
        modelClaimCount: observed?.claimCount ?? 0,
        modelCitationBound: observed?.citedSource ?? false,
        publicSourceOrAnswerLeak: sourceTextLeak,
        contextFreshlyGeneratedByHttp: sameActorQuestion,
        independentSemanticGold: false,
        fullClaimEntailmentVerified: false,
        productionAdmission: false,
        releaseGateAccepted: false,
      };
      const file = path.resolve(
        import.meta.dirname,
        g172Duplicated
          ? "../../../reports/local/s2-g80-pipeline-20261107/G172-REAL-SOURCE-PROJECTION-DUPLICATED-20261108.json"
          : "../../../reports/local/s2-g80-pipeline-20261107/G169-REAL-SOURCE-PROJECTION-CANONICAL-20261108.json",
      );
      await writeFile(file, JSON.stringify(report, null, 2) + "\n", {
        encoding: "utf8",
        flag: "wx",
      });
      // Strict checks after immutable receipt. Do not turn the real provider
      // refusal, SQL recall miss or semantic withholding into a green test.
      expect(contextCode).toBe(200);
      expect(boundProjection).toBe(true);
      expect(sameActorQuestion).toBe(true);
      expect(writerCode).toBe(200);
      if (g172Duplicated) {
        expect(report.duplicatedRequestObserved).toBe(true);
        expect(report.duplicatedResponseExactSchema).toBe(true);
      } else {
        expect(report.canonicalRequestObserved).toBe(true);
        expect(report.canonicalResponseExactSchema).toBe(true);
      }
      expect(report.publicSourceOrAnswerLeak).toBe(false);
      expect(report.releaseGateAccepted).toBe(false);
    },
    360_000,
  );

  runG174(
    "G174 multi-question real SOURCE projection A/B diagnostic",
    async () => {
      const claimsOnly = g197ClaimsOnly;
      const canonical =
        g174Canonical ||
        g181GuidedCanonical ||
        g184StatementsFirst ||
        g187BuiltStatementsFirst ||
        g190CombinedCanonical ||
        g205CompactNative ||
        g211PhaseAttribution ||
        g214ParallelReader ||
        contextPhaseEval ||
        newFamily;
      const expectedDatabase = g241ClausePriority
        ? "/akp_s2_g241_test_isolated"
        : g232ClauseCoverage
          ? "/akp_s2_g232_test_isolated"
          : g230GuidedMultisource
            ? "/akp_s2_g230_test_isolated"
            : g228SourceE5
              ? "/akp_s2_g228_test_isolated"
              : g227RealTwoSource
                ? "/akp_s2_g227_test_isolated"
                : g222RequestScopedReader
                  ? "/akp_s2_g222_test_isolated"
                  : g218ReaderDeferred
                    ? "/akp_s2_g218_test_isolated"
                    : g217ContextPhases
                      ? "/akp_s2_g217_test_isolated"
                      : g214ParallelReader
                        ? "/akp_s2_g214_test_isolated"
                        : g211PhaseAttribution
                          ? "/akp_s2_g211_test_isolated"
                          : g207FamilyCompactCodes
                            ? "/akp_s2_g207_test_isolated"
                            : g205CompactNative
                              ? "/akp_s2_g205_test_isolated"
                              : g197ClaimsOnly
                                ? "/akp_s2_g197_test_isolated"
                                : g193NewFamilyOrdered
                                  ? "/akp_s2_g193_test_isolated"
                                  : g192NewFamilyBaseline
                                    ? "/akp_s2_g192_test_isolated"
                                    : g190CombinedCanonical
                                      ? "/akp_s2_g190_test_isolated"
                                      : g187BuiltStatementsFirst
                                        ? "/akp_s2_g187_test_isolated"
                                        : g184StatementsFirst
                                          ? "/akp_s2_g184_test_isolated"
                                          : g181GuidedCanonical
                                            ? "/akp_s2_g181_test_isolated"
                                            : canonical
                                              ? "/akp_s2_g174_test_isolated"
                                              : g177DuplicatedReplay
                                                ? "/akp_s2_g177_test_isolated"
                                                : "/akp_s2_g175_test_isolated";
      const expectedBucket = g241ClausePriority
        ? "s2-g241-source-lab"
        : g232ClauseCoverage
          ? "s2-g232-source-lab"
          : g230GuidedMultisource
            ? "s2-g230-source-lab"
            : g228SourceE5
              ? "s2-g228-source-lab"
              : g227RealTwoSource
                ? "s2-g227-source-lab"
                : g222RequestScopedReader
                  ? "s2-g222-source-lab"
                  : g218ReaderDeferred
                    ? "s2-g218-source-lab"
                    : g217ContextPhases
                      ? "s2-g217-source-lab"
                      : g214ParallelReader
                        ? "s2-g214-source-lab"
                        : g211PhaseAttribution
                          ? "s2-g211-source-lab"
                          : g207FamilyCompactCodes
                            ? "s2-g207-source-lab"
                            : g205CompactNative
                              ? "s2-g205-source-lab"
                              : g197ClaimsOnly
                                ? "s2-g197-source-lab"
                                : g193NewFamilyOrdered
                                  ? "s2-g193-source-lab"
                                  : g192NewFamilyBaseline
                                    ? "s2-g192-source-lab"
                                    : g190CombinedCanonical
                                      ? "s2-g190-source-lab"
                                      : g187BuiltStatementsFirst
                                        ? "s2-g187-source-lab"
                                        : g184StatementsFirst
                                          ? "s2-g184-source-lab"
                                          : g181GuidedCanonical
                                            ? "s2-g181-source-lab"
                                            : canonical
                                              ? "s2-g174-source-lab"
                                              : g177DuplicatedReplay
                                                ? "s2-g177-source-lab"
                                                : "s2-g175-source-lab";
      const url = process.env.DATABASE_URL ?? "";
      if (
        (g228SourceE5
          ? process.env.AKP_SOURCE_VECTOR_ENABLED !== "true"
          : process.env.AKP_SOURCE_VECTOR_ENABLED === "true") ||
        Number(g174Canonical) +
          Number(g175Duplicated) +
          Number(g177DuplicatedReplay) +
          Number(g181GuidedCanonical) +
          Number(g184StatementsFirst) +
          Number(g187BuiltStatementsFirst) +
          Number(g190CombinedCanonical) +
          Number(g192NewFamilyBaseline) +
          Number(g193NewFamilyOrdered) +
          Number(g197ClaimsOnly) +
          Number(g205CompactNative) +
          Number(g207FamilyCompactCodes) +
          Number(g211PhaseAttribution) +
          Number(g214ParallelReader) +
          Number(g217ContextPhases) +
          Number(g218ReaderDeferred) +
          Number(g222RequestScopedReader) +
          Number(g227RealTwoSource) !==
          1 ||
        !url ||
        new URL(url).hostname !== "127.0.0.1" ||
        new URL(url).pathname !== expectedDatabase ||
        process.env.AKP_RAW_ENDPOINT !== "http://127.0.0.1:59012" ||
        process.env.AKP_RAW_BUCKET !== expectedBucket ||
        (g211PhaseAttribution || g214ParallelReader || contextPhaseEval
          ? process.env.AKP_S2_G211_OLLAMA_URL !== "http://127.0.0.1:11439" ||
            process.env.AKP_EVIDENCE_READER_BASE_URL !==
              "http://127.0.0.1:11439"
          : process.env.AKP_S2_G211_OLLAMA_URL === "http://127.0.0.1:11439") ||
        process.env.AKP_S2_SOURCE_DISCOVERY_SHADOW_ENABLED !== "true" ||
        (g181GuidedCanonical || g190CombinedCanonical || g230GuidedMultisource
          ? process.env.AKP_S2_SOURCE_ANSWERABILITY_GUIDANCE_EVAL_ENABLED !==
            "true"
          : process.env.AKP_S2_SOURCE_ANSWERABILITY_GUIDANCE_EVAL_ENABLED ===
            "true") ||
        (g232ClauseCoverage
          ? process.env.AKP_S2_SOURCE_TWO_CLAUSE_COVERAGE_EVAL_ENABLED !==
            "true"
          : process.env.AKP_S2_SOURCE_TWO_CLAUSE_COVERAGE_EVAL_ENABLED ===
            "true") ||
        (g241ClausePriority
          ? process.env.AKP_S2_SOURCE_CLAUSE_FIRST_EVAL_ENABLED !== "true"
          : process.env.AKP_S2_SOURCE_CLAUSE_FIRST_EVAL_ENABLED === "true") ||
        (g184StatementsFirst ||
        g187BuiltStatementsFirst ||
        g190CombinedCanonical ||
        g193NewFamilyOrdered ||
        g205CompactNative ||
        g207FamilyCompactCodes ||
        g211PhaseAttribution ||
        g214ParallelReader ||
        contextPhaseEval
          ? process.env.AKP_S2_SOURCE_STATEMENTS_FIRST_EVAL_ENABLED !== "true"
          : process.env.AKP_S2_SOURCE_STATEMENTS_FIRST_EVAL_ENABLED ===
            "true") ||
        (canonical
          ? process.env.AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED !== "true"
          : process.env.AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED === "true") ||
        (claimsOnly
          ? process.env.AKP_S2_SOURCE_CLAIMS_ONLY_EVAL_ENABLED !== "true"
          : process.env.AKP_S2_SOURCE_CLAIMS_ONLY_EVAL_ENABLED === "true") ||
        (g205CompactNative ||
        g207FamilyCompactCodes ||
        g211PhaseAttribution ||
        g214ParallelReader ||
        contextPhaseEval
          ? process.env.AKP_S2_SOURCE_COMPACT_CONTEXT_EVAL_ENABLED !== "true"
          : process.env.AKP_S2_SOURCE_COMPACT_CONTEXT_EVAL_ENABLED ===
            "true") ||
        (g214ParallelReader
          ? process.env.AKP_S2_SOURCE_PARALLEL_READER_EVAL_ENABLED !== "true"
          : process.env.AKP_S2_SOURCE_PARALLEL_READER_EVAL_ENABLED ===
            "true") ||
        (contextPhaseEval
          ? process.env.AKP_S2_CONTEXT_PHASE_TIMING_EVAL_ENABLED !== "true"
          : process.env.AKP_S2_CONTEXT_PHASE_TIMING_EVAL_ENABLED === "true") ||
        (deferredReaderEval
          ? process.env.AKP_S2_CONTEXT_DEFER_SOURCE_READER_EVAL_ENABLED !==
            "true"
          : process.env.AKP_S2_CONTEXT_DEFER_SOURCE_READER_EVAL_ENABLED ===
            "true") ||
        (g207FamilyCompactCodes
          ? process.env.AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED !==
              "true" ||
            process.env.AKP_S2_SOURCE_CODE_REQUIRED_EVAL_ENABLED !== "true"
          : process.env.AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED ===
              "true" ||
            process.env.AKP_S2_SOURCE_CODE_REQUIRED_EVAL_ENABLED === "true")
      )
        throw Error("G174_175_REFUSE_CROSS_LAB_OR_CONTRACT");
      const native = new S2PinnedLocalOllamaWriter({
        model: process.env.AKP_S2_REAL_NATIVE_MODEL ?? "",
        modelDigestSha256: process.env.AKP_S2_REAL_NATIVE_DIGEST ?? "",
        codeCommitSha: process.env.AKP_BUILD_COMMIT_SHA ?? "",
        ...(g211PhaseAttribution || g214ParallelReader || contextPhaseEval
          ? { baseUrl: "http://127.0.0.1:11439" as const }
          : {}),
      });
      if (
        native.model !== "qwen2.5:7b-instruct" ||
        native.modelDigestSha256 !==
          "845dbda0ea48ed749caafd9e6037047aa19acfcfd82e704d7ca97d631a0b697e" ||
        !/^[a-f0-9]{40}$/u.test(native.codeCommitSha)
      )
        throw Error("G174_175_MODEL_OR_HEAD_NOT_PINNED");
      let providerAttempts = 0;
      // SOURCE discovery may reorder documents by query relevance.
      // Citation sections must bind by actual SOURCE identity, not position.
      let currentG227CitationIds: {
        first: string | null;
        second: string | null;
      } = { first: null, second: null };
      const providerErrors: Array<{
        index: number;
        reason: string;
      }> = [];
      const phaseByAttempt: Array<
        ReturnType<typeof native.getLastPhaseTiming>
      > = [];
      const observedResponses: Array<{
        requestContractMatched: boolean;
        compactCtxObserved: boolean;
        claimsOnlyRequestObserved: boolean;
        canonicalStatementsFirst: boolean;
        sourceFaithfulGuidanceObserved: boolean;
        responseExactSchema: boolean;
        parsed: boolean;
        abstained: boolean | null;
        claims: number;
        citationBound: boolean;
        distinctCitationCount: number;
        crossDocumentAttributionAnchorsMatched: boolean;
        firstActorCited: boolean;
        secondActorCited: boolean;
        answerSha256: string | null;
      }> = [];
      const observedProvider: S2AtomicWriterProvider = {
        id: native.id,
        model: native.model,
        modelDigestSha256: native.modelDigestSha256,
        codeCommitSha: native.codeCommitSha,
        async generate(requestBytes: Uint8Array) {
          const request = JSON.parse(
            Buffer.from(requestBytes).toString("utf8"),
          ) as {
            format?: {
              required?: string[];
              properties?: Record<string, unknown>;
            };
            messages?: Array<{ content?: string }>;
            options?: { num_ctx?: number };
          };
          const required = request.format?.required?.join(",");
          const output = {
            compactCtxObserved: request.options?.num_ctx === 4096,
            requestContractMatched: claimsOnly
              ? required === "statements" &&
                Object.keys(request.format?.properties ?? {}).join(",") ===
                  "statements"
              : canonical
                ? required === "statements,abstained" &&
                  !Object.hasOwn(request.format?.properties ?? {}, "answerText")
                : required === "answerText,statements,abstained" &&
                  Object.hasOwn(request.format?.properties ?? {}, "answerText"),
            claimsOnlyRequestObserved:
              claimsOnly &&
              required === "statements" &&
              Object.keys(request.format?.properties ?? {}).join(",") ===
                "statements",
            canonicalStatementsFirst:
              canonical &&
              Object.keys(request.format?.properties ?? {}).join(",") ===
                "statements,abstained",
            sourceFaithfulGuidanceObserved:
              request.messages?.some((m) =>
                m.content?.includes("Source-faithful answerability check"),
              ) === true,
            responseExactSchema: false,
            parsed: false,
            abstained: null as boolean | null,
            claims: 0,
            citationBound: false,
            distinctCitationCount: 0,
            crossDocumentAttributionAnchorsMatched: false,
            firstActorCited: false,
            secondActorCited: false,
            answerSha256: null as string | null,
          };
          const invocation = providerAttempts++;
          let bytes: Uint8Array;
          try {
            bytes = await native.generate(requestBytes);
          } catch (error) {
            const reason =
              error instanceof DOMException &&
              ["TimeoutError", "AbortError"].includes(error.name)
                ? error.name
                : error instanceof Error &&
                    /^S2_WRITER_PROVIDER_[A-Z_]+$/u.test(error.message)
                  ? error.message
                  : "UNCLASSIFIED_PROVIDER_FAILURE";
            providerErrors.push({ index: invocation, reason });
            throw error;
          } finally {
            // Private closed-schema phase timings only. Never persist SOURCE,
            // generated answer, URL, raw provider errors, or auth context.
            phaseByAttempt.push(native.getLastPhaseTiming());
          }
          try {
            const envelope = JSON.parse(
              Buffer.from(bytes).toString("utf8"),
            ) as {
              message?: { content?: string };
            };
            const json = JSON.parse(envelope.message?.content ?? "") as {
              answerText?: unknown;
              abstained?: unknown;
              statements?: Array<{ text?: unknown; citationId?: unknown }>;
            };
            output.responseExactSchema =
              Object.keys(json).sort().join(",") ===
              (claimsOnly
                ? "statements"
                : canonical
                  ? "abstained,statements"
                  : "abstained,answerText,statements");
            if (
              output.responseExactSchema &&
              (claimsOnly || typeof json.abstained === "boolean") &&
              Array.isArray(json.statements) &&
              json.statements.every((s) => typeof s.text === "string") &&
              (canonical || claimsOnly || typeof json.answerText === "string")
            ) {
              output.parsed = true;
              output.abstained = claimsOnly
                ? json.statements.length === 0
                : (json.abstained as boolean);
              output.claims = json.statements.length;
              output.citationBound =
                json.statements.length > 0 &&
                json.statements.every((s) =>
                  g227RealTwoSource
                    ? s.citationId === currentG227CitationIds.first ||
                      s.citationId === currentG227CitationIds.second
                    : s.citationId === "SECTION1",
                );
              if (g227RealTwoSource) {
                const cites = new Set(json.statements.map((s) => s.citationId));
                output.distinctCitationCount = cites.size;
                output.firstActorCited = json.statements.some(
                  (s) =>
                    s.citationId === currentG227CitationIds.first &&
                    typeof s.text === "string" &&
                    s.text.includes("Mara Ives"),
                );
                output.secondActorCited = json.statements.some(
                  (s) =>
                    s.citationId === currentG227CitationIds.second &&
                    typeof s.text === "string" &&
                    s.text.includes("Devika Noor"),
                );
                output.crossDocumentAttributionAnchorsMatched =
                  json.statements.some(
                    (s) =>
                      s.citationId === currentG227CitationIds.first &&
                      typeof s.text === "string" &&
                      s.text.includes("Mara Ives"),
                  ) &&
                  json.statements.some(
                    (s) =>
                      s.citationId === currentG227CitationIds.second &&
                      typeof s.text === "string" &&
                      s.text.includes("Devika Noor"),
                  );
              }
              output.answerSha256 = sha(
                canonical || claimsOnly
                  ? json.statements.map((s) => s.text as string).join(" ")
                  : (json.answerText as string),
              );
            }
          } catch {
            // No raw model content is logged, stored or rewritten here.
          }
          observedResponses.push(output);
          return bytes;
        },
      };
      const cases = g227RealTwoSource
        ? [
            {
              id: "en-calibration",
              q: "Who calibrated module VM-27?",
              language: "en",
              authorExpectation: "ANSWERABLE",
            },
            {
              id: "en-permit",
              q: "Who approved inspection permit IP-73 for module VM-27?",
              language: "en",
              authorExpectation: "ANSWERABLE",
            },
            {
              id: "en-composed",
              q: "Who calibrated module VM-27 and who approved its inspection permit IP-73?",
              language: "en",
              authorExpectation: "ANSWERABLE_MULTISOURCE",
            },
            {
              id: "es-composed",
              q: "¿Quién calibró el módulo VM-27 y quién aprobó su permiso de inspección IP-73?",
              language: "es",
              authorExpectation: "ANSWERABLE_MULTISOURCE",
            },
            {
              id: "en-unknown-permit",
              q: "Who approved permit IP-99 for module VM-27?",
              language: "en",
              authorExpectation: "NOT_SUPPORTED_BY_SOURCE",
            },
            {
              id: "en-unsupported-causality",
              q: "Did Devika Noor approve permit IP-73 because Mara Ives calibrated VM-27?",
              language: "en",
              authorExpectation: "NOT_SUPPORTED_BY_SOURCE",
            },
          ]
        : newFamily
          ? [
              {
                id: "en-original",
                q: question,
                language: "en",
                authorExpectation: "ANSWERABLE",
              },
              {
                id: "en-paraphrase",
                q: "On what date did Asha Venn install filter ZF-18?",
                language: "en",
                authorExpectation: "ANSWERABLE",
              },
              {
                id: "es-cross-language",
                q: "¿Quién reemplazó el filtro ZF-19?",
                language: "es",
                authorExpectation: "ANSWERABLE",
              },
              {
                id: "en-other-entity",
                q: "Who installed filter ZF-21?",
                language: "en",
                authorExpectation: "NOT_SUPPORTED_BY_SOURCE",
              },
              {
                id: "en-unsupported-date",
                q: "Did Asha Venn install filter ZF-18 on 5 June 2025?",
                language: "en",
                authorExpectation: "NOT_SUPPORTED_BY_SOURCE",
              },
              {
                id: "en-unreviewed-composite",
                q: "Who installed ZF-18 and approved permit PP-8?",
                language: "en",
                authorExpectation: "NOT_SUPPORTED_BY_SOURCE",
              },
            ]
          : ([
              {
                id: "en-original",
                q: question,
                language: "en",
                authorExpectation: "ANSWERABLE",
              },
              {
                id: "en-paraphrase",
                q: "What manages Rust versions and tools?",
                language: "en",
                authorExpectation: "ANSWERABLE",
              },
              {
                id: "es-cross-language",
                q: "¿Qué herramienta gestiona las versiones y herramientas de Rust?",
                language: "es",
                authorExpectation: "ANSWERABLE",
              },
              {
                id: "en-other-entity",
                q: "Which tool manages Python versions and tools?",
                language: "en",
                authorExpectation: "NOT_SUPPORTED_BY_SOURCE",
              },
              {
                id: "en-unsupported-date",
                q: "Which tool managed Rust versions and tools on 12 May 2021?",
                language: "en",
                authorExpectation: "NOT_SUPPORTED_BY_SOURCE",
              },
              {
                id: "en-unreviewed-composite",
                q: "Which tool manages Rust versions and Go versions and tools together?",
                language: "en",
                authorExpectation: "NOT_SUPPORTED_BY_SOURCE",
              },
            ] as const);
      const rows: Array<Record<string, unknown>> = [];
      let requestScopeControl: {
        noHeaderNormalReader: boolean;
        invalidHeaderDenied: boolean;
      } | null = null;
      const contextPhaseEvents: Array<{ stage: string; elapsedMs: number }> =
        [];
      const real = buildServer({
        s2AtomicWriterProvider: observedProvider,
        ...(contextPhaseEval
          ? {
              contextPhaseTimingSink: (timing: {
                stage: string;
                elapsedMs: number;
              }) => {
                if (
                  Object.keys(timing).sort().join(",") !==
                  "elapsedMs,schema,stage"
                ) {
                  throw Error("G217_PRIVATE_TELEMETRY_SCHEMA_INVALID");
                }
                contextPhaseEvents.push({
                  stage: timing.stage,
                  elapsedMs: timing.elapsedMs,
                });
              },
            }
          : {}),
      });
      try {
        const endpoint = await real.listen({ host: "127.0.0.1", port: 0 });
        for (const item of cases) {
          const started = performance.now();
          const phaseCursor = contextPhaseEvents.length;
          const contextStarted = performance.now();
          let custodyQueryMs: number | null = null;
          let writerRouteMs: number | null = null;
          const response = await fetch(endpoint + "/v1/context", {
            method: "POST",
            headers: {
              Authorization: "Bearer " + token,
              "Content-Type": "application/json",
              "Idempotency-Key": randomUUID() + "-" + randomUUID(),
              ...(deferredReaderEval
                ? { "x-akp-s2-eval-reader-mode": "defer-to-writer-v1" }
                : {}),
            },
            body: JSON.stringify({
              query: item.q,
              spaceId,
              vaultId,
              vaultIds: [],
              federated: false,
              intent: "CONCEPTUAL",
              types: [],
              minimumTrust: "MACHINE_SUPPORTED",
              mode: "SOURCE_BACKED",
              limit: 6,
              packetMode: "FULL_CONTEXT_PACKET",
              contextLevel: "L2",
              maxTokens: 1200,
              reasoningMode: "DIRECT",
              includeSourceCandidates: true,
            }),
            signal: AbortSignal.timeout(35000),
          });
          const context = (await response.json()) as Record<string, unknown>;
          const contextHttpMs = Math.round(performance.now() - contextStarted);
          if (deferredReaderEval && response.status === 200) {
            const conf = context.retrievalConfiguration as
              { warnings?: string[] } | undefined;
            const src = context.sourceDiscovery as
              { readerObservations?: unknown[] } | undefined;
            expect(conf?.warnings).toContain(
              "SOURCE_READER_DEFERRED_TO_WRITER_DEV",
            );
            expect(src?.readerObservations ?? []).toHaveLength(0);
          }
          const privateContextStages = contextPhaseEval
            ? contextPhaseEvents.slice(phaseCursor)
            : [];
          const discovery = context.sourceDiscovery as
            | {
                status?: string;
                candidateOnly?: boolean;
                references?: Array<{
                  sourceId?: string;
                  sourceArtifactId?: string;
                  sourceSha256?: string;
                  vaultId?: string;
                }>;
              }
            | undefined;
          const g227References = discovery?.references ?? [];
          const projectionBound = g227RealTwoSource
            ? discovery?.status === "SEARCHED" &&
              discovery.candidateOnly === true &&
              g227References.length >= 1 &&
              g227References.length <= 2 &&
              g227References.every(
                (ref) =>
                  ref.vaultId === vaultId &&
                  ((ref.sourceId === sourceId &&
                    ref.sourceArtifactId === artifactId &&
                    ref.sourceSha256 === sha(raw)) ||
                    (ref.sourceId === g227SecondSourceId &&
                      ref.sourceArtifactId === g227SecondArtifactId &&
                      ref.sourceSha256 === sha(g227SecondRaw))),
              )
            : discovery?.status === "SEARCHED" &&
              discovery.candidateOnly === true &&
              Array.isArray(discovery.references) &&
              discovery.references.length === 1 &&
              discovery.references[0]?.sourceId === sourceId &&
              discovery.references[0]?.sourceArtifactId === artifactId &&
              discovery.references[0]?.sourceSha256 === sha(raw) &&
              discovery.references[0]?.vaultId === vaultId;
          if (g227RealTwoSource) {
            const sectionFor = (id: string): string | null => {
              const index = g227References.findIndex((r) => r.sourceId === id);
              return index === -1 ? null : "SECTION" + (index + 1);
            };
            currentG227CitationIds = {
              first: sectionFor(sourceId),
              second: sectionFor(g227SecondSourceId),
            };
          }
          const packetId =
            typeof context.packetId === "string" ? context.packetId : null;
          const packetHash =
            typeof context.packetHash === "string" ? context.packetHash : null;
          const prior = observedResponses.length;
          const attemptsBefore = providerAttempts;
          let actorQuestionBound = false;
          let writerHttp: number | null = null;
          let writerBody: Record<string, unknown> = {};
          let leak = false;
          if (response.status === 200 && packetId && packetHash) {
            const custodyStarted = performance.now();
            const persisted = await db.pool.query<{
              actor_id: string;
              packet_hash: string;
              packet: { query?: string };
            }>(
              "select actor_id,packet_hash,packet from context_packets where id=$1 and space_id=$2",
              [packetId, spaceId],
            );
            custodyQueryMs = Math.round(performance.now() - custodyStarted);
            actorQuestionBound =
              persisted.rowCount === 1 &&
              persisted.rows[0]?.actor_id === userId &&
              persisted.rows[0]?.packet_hash === packetHash &&
              persisted.rows[0]?.packet?.query === item.q;
            if (projectionBound && actorQuestionBound) {
              const writerRouteStarted = performance.now();
              const result = await fetch(
                endpoint + "/v1/s2/source-discovery/generate-audit",
                {
                  method: "POST",
                  headers: {
                    Authorization: "Bearer " + token,
                    "Content-Type": "application/json",
                  },
                  body: JSON.stringify({
                    packetId,
                    packetHash,
                    language: item.language,
                  }),
                  signal: AbortSignal.timeout(
                    g232ClauseCoverage ? 90000 : 35000,
                  ),
                },
              );
              writerHttp = result.status;
              writerBody = (await result.json()) as Record<string, unknown>;
              writerRouteMs = Math.round(
                performance.now() - writerRouteStarted,
              );
              const publicBody = JSON.stringify(writerBody);
              leak =
                publicBody.includes(sourceBody) ||
                publicBody.includes(rawText) ||
                (g227RealTwoSource &&
                  (publicBody.includes(g227SecondBody) ||
                    publicBody.includes(g227SecondRawText))) ||
                Object.hasOwn(writerBody, "answerText") ||
                Object.hasOwn(writerBody, "statements");
            }
          }
          const nativeObservations = observedResponses.slice(prior);
          const aggregateTwoClauses =
            g232ClauseCoverage &&
            item.authorExpectation === "ANSWERABLE_MULTISOURCE" &&
            nativeObservations.length === 2;
          const observed = aggregateTwoClauses
            ? {
                ...nativeObservations[0]!,
                requestContractMatched: nativeObservations.every(
                  (o) => o.requestContractMatched,
                ),
                canonicalStatementsFirst: nativeObservations.every(
                  (o) => o.canonicalStatementsFirst,
                ),
                compactCtxObserved: nativeObservations.every(
                  (o) => o.compactCtxObserved,
                ),
                responseExactSchema: nativeObservations.every(
                  (o) => o.responseExactSchema,
                ),
                parsed: nativeObservations.every((o) => o.parsed),
                abstained: nativeObservations.some((o) => o.abstained),
                claims: nativeObservations.reduce(
                  (sum, o) => sum + o.claims,
                  0,
                ),
                citationBound: nativeObservations.every((o) => o.citationBound),
                distinctCitationCount:
                  Number(nativeObservations.some((o) => o.firstActorCited)) +
                  Number(nativeObservations.some((o) => o.secondActorCited)),
                crossDocumentAttributionAnchorsMatched:
                  nativeObservations.some((o) => o.firstActorCited) &&
                  nativeObservations.some((o) => o.secondActorCited),
                answerSha256:
                  typeof writerBody.answerSha256 === "string"
                    ? writerBody.answerSha256
                    : null,
              }
            : (nativeObservations[0] ?? null);
          rows.push({
            id: item.id,
            questionSha256: sha(item.q),
            language: item.language,
            authorExpectation: item.authorExpectation,
            contextHttp: response.status,
            contextStatus: context.status ?? null,
            sourceProjectionBound: projectionBound,
            ...(g227RealTwoSource
              ? {
                  discoveredSourceCount: g227References.length,
                  discoveredFirstSource: g227References.some(
                    (r) => r.sourceId === sourceId,
                  ),
                  discoveredSecondSource: g227References.some(
                    (r) => r.sourceId === g227SecondSourceId,
                  ),
                }
              : {}),
            actorQuestionBound,
            writerHttp,
            writerStatus: writerBody.status ?? writerBody.code ?? null,
            modelInvoked: providerAttempts > attemptsBefore,
            providerResponseObserved: observed !== null,
            routeReportedModelInvoked: writerBody.modelInvoked === true,
            ...(g232ClauseCoverage
              ? {
                  nativeModelCalls: nativeObservations.length,
                  deterministicClauseAssembly:
                    writerBody.deterministicClauseAssembly === true,
                }
              : {}),
            providerFailureCategory:
              providerErrors.find((e) => e.index === attemptsBefore)?.reason ??
              null,
            requestContractMatched: observed?.requestContractMatched ?? false,
            compactCtxObserved: observed?.compactCtxObserved ?? false,
            pinMs: phaseByAttempt[attemptsBefore]?.pinMs ?? null,
            chatMs: phaseByAttempt[attemptsBefore]?.chatMs ?? null,
            providerPhase: phaseByAttempt[attemptsBefore]?.phase ?? null,
            ...(g211PhaseAttribution || g214ParallelReader || contextPhaseEval
              ? {
                  contextHttpMs,
                  custodyQueryMs,
                  writerRouteMs,
                  writerOutsideNativeProviderMs:
                    writerRouteMs === null ||
                    phaseByAttempt[attemptsBefore] === null ||
                    phaseByAttempt[attemptsBefore] === undefined
                      ? null
                      : Math.max(
                          0,
                          writerRouteMs -
                            phaseByAttempt[attemptsBefore]!.totalMs,
                        ),
                  transportAndCustodyMeasured: true,
                }
              : {}),
            ...(contextPhaseEval
              ? {
                  privateContextStages,
                  contextStageCount: privateContextStages.length,
                }
              : {}),
            claimsOnlyRequestObserved:
              observed?.claimsOnlyRequestObserved ?? false,
            canonicalStatementsFirst:
              observed?.canonicalStatementsFirst ?? false,
            sourceFaithfulGuidanceObserved:
              observed?.sourceFaithfulGuidanceObserved ?? false,
            responseExactSchema: observed?.responseExactSchema ?? false,
            parsed: observed?.parsed ?? false,
            abstained: observed?.abstained ?? null,
            claims: observed?.claims ?? 0,
            citationBound: observed?.citationBound ?? false,
            ...(g227RealTwoSource
              ? {
                  distinctCitationCount: observed?.distinctCitationCount ?? 0,
                  crossDocumentAttributionAnchorsMatched:
                    observed?.crossDocumentAttributionAnchorsMatched ?? false,
                }
              : {}),
            answerSha256: observed?.answerSha256 ?? null,
            publicSourceOrAnswerLeak: leak,
            endToEndMs: Math.round(performance.now() - started),
          });
        }
        if (g222RequestScopedReader) {
          const normalPayload = JSON.stringify({
            query: question,
            spaceId,
            vaultId,
            vaultIds: [],
            federated: false,
            intent: "CONCEPTUAL",
            types: [],
            minimumTrust: "MACHINE_SUPPORTED",
            mode: "SOURCE_BACKED",
            limit: 6,
            packetMode: "FULL_CONTEXT_PACKET",
            contextLevel: "L2",
            maxTokens: 1200,
            reasoningMode: "DIRECT",
            includeSourceCandidates: true,
          });
          const normal = await fetch(endpoint + "/v1/context", {
            method: "POST",
            headers: {
              Authorization: "Bearer " + token,
              "Content-Type": "application/json",
              "Idempotency-Key": randomUUID() + "-" + randomUUID(),
            },
            body: normalPayload,
            signal: AbortSignal.timeout(35000),
          });
          const normalBody = (await normal.json()) as Record<string, unknown>;
          const normalConf = normalBody.retrievalConfiguration as
            { warnings?: string[] } | undefined;
          const normalSource = normalBody.sourceDiscovery as
            { readerObservations?: unknown[] } | undefined;
          const noHeaderNormalReader =
            normal.status === 200 &&
            (normalSource?.readerObservations?.length ?? 0) > 0 &&
            !normalConf?.warnings?.includes(
              "SOURCE_READER_DEFERRED_TO_WRITER_DEV",
            );
          const invalid = await fetch(endpoint + "/v1/context", {
            method: "POST",
            headers: {
              Authorization: "Bearer " + token,
              "Content-Type": "application/json",
              "x-akp-s2-eval-reader-mode": "unexpected",
              "Idempotency-Key": randomUUID() + "-" + randomUUID(),
            },
            body: normalPayload,
            signal: AbortSignal.timeout(35000),
          });
          const invalidBody = (await invalid.json()) as Record<string, unknown>;
          const invalidHeaderDenied =
            invalid.status === 400 &&
            invalidBody.code === "INVALID_S2_EVAL_READER_MODE";
          requestScopeControl = { noHeaderNormalReader, invalidHeaderDenied };
        }
      } finally {
        await real.close();
      }
      const receipt = {
        schema: g241ClausePriority
          ? "akp.s2.g241.clause-priority-real-source.dev.v1"
          : g232ClauseCoverage
            ? "akp.s2.g232.two-clause-source-coverage.dev.v1"
            : g230GuidedMultisource
              ? "akp.s2.g230.guided-e5-real-two-source-writer.dev.v1"
              : g228SourceE5
                ? "akp.s2.g228.e5-real-two-source-custody-writer.dev.v1"
                : g227RealTwoSource
                  ? "akp.s2.g227.real-two-source-custody-writer.dev.v1"
                  : g222RequestScopedReader
                    ? "akp.s2.g222.request-scoped-context-reader.dev.v1"
                    : g218ReaderDeferred
                      ? "akp.s2.g218.deferred-context-reader.dev.v1"
                      : g217ContextPhases
                        ? "akp.s2.g217.context-phase-attribution.dev.v1"
                        : g214ParallelReader
                          ? "akp.s2.g214.parallel-reader-source-phase.dev.v1"
                          : g211PhaseAttribution
                            ? "akp.s2.g211.e2e-http-context-custody-writer-phase.dev.v1"
                            : g207FamilyCompactCodes
                              ? "akp.s2.g207.compact-codes-new-source-family.dev.v1"
                              : g205CompactNative
                                ? "akp.s2.g205.compact-source-context-writer.dev.v1"
                                : g197ClaimsOnly
                                  ? "akp.s2.g197.claims-only-source.dev.v1"
                                  : g193NewFamilyOrdered
                                    ? "akp.s2.g193.new-family-statements-first.dev.v1"
                                    : g192NewFamilyBaseline
                                      ? "akp.s2.g192.new-family-canonical-baseline.dev.v1"
                                      : g190CombinedCanonical
                                        ? "akp.s2.g190.built-guided-statements-first.dev.v1"
                                        : g187BuiltStatementsFirst
                                          ? "akp.s2.g187.built-source-statements-first.dev.v1"
                                          : g184StatementsFirst
                                            ? "akp.s2.g184.source-multi-statements-first.dev.v1"
                                            : g181GuidedCanonical
                                              ? "akp.s2.g181.source-multi-guided-canonical.dev.v1"
                                              : canonical
                                                ? "akp.s2.g174.source-multi-canonical.dev.v1"
                                                : g177DuplicatedReplay
                                                  ? "akp.s2.g177.source-multi-duplicated-replay.dev.v1"
                                                  : "akp.s2.g175.source-multi-duplicated.dev.v1",
        contract: g197ClaimsOnly
          ? "CLAIMS_ONLY"
          : canonical
            ? "CANONICAL_CLAIMS"
            : "DUPLICATED_ANSWER",
        providerFailureInstrumentation: g177DuplicatedReplay,
        replayOfExposedG175WithoutPromptOrTimeoutChanges: g177DuplicatedReplay,
        guidedPromptOptIn:
          g181GuidedCanonical || g190CombinedCanonical || g230GuidedMultisource,
        statementsFirstOptIn:
          g184StatementsFirst ||
          g187BuiltStatementsFirst ||
          g190CombinedCanonical ||
          g193NewFamilyOrdered ||
          g205CompactNative ||
          g207FamilyCompactCodes ||
          g211PhaseAttribution ||
          g214ParallelReader ||
          contextPhaseEval,
        compactContextOptIn:
          g205CompactNative ||
          g207FamilyCompactCodes ||
          g211PhaseAttribution ||
          g214ParallelReader ||
          contextPhaseEval,
        endToEndPhaseTimingOptIn:
          g211PhaseAttribution || g214ParallelReader || contextPhaseEval,
        contextStageTelemetryOptIn: contextPhaseEval,
        sourceContextReaderDeferredOptIn: deferredReaderEval,
        requestScopedHeaderAndEvaluatorPermissionRequired:
          g222RequestScopedReader,
        ...(g222RequestScopedReader ? { requestScopeControl } : {}),
        parallelOneClaimReaderOptIn: g214ParallelReader,
        lexicalCodeRequiredOptIn: g207FamilyCompactCodes,
        explicitlyBuiltEvaluator:
          g187BuiltStatementsFirst ||
          g190CombinedCanonical ||
          g192NewFamilyBaseline ||
          g193NewFamilyOrdered ||
          g197ClaimsOnly ||
          g205CompactNative ||
          g207FamilyCompactCodes ||
          g211PhaseAttribution ||
          g214ParallelReader ||
          contextPhaseEval,
        guidedPromptVersion:
          g181GuidedCanonical || g190CombinedCanonical || g230GuidedMultisource
            ? "SOURCE_ATOMIC_V2"
            : "BASELINE",
        sourceE5ReadyByFullOperationalIndexer: g228SourceE5,
        twoExplicitClausesEvalOptIn: g232ClauseCoverage,
        clauseOriginalOrderRankedEvalOptIn: g241ClausePriority,
        authorExposedSourceSha256: sha(raw),
        ...(g227RealTwoSource
          ? {
              distinctSourceCount: 2,
              secondSourceSha256: sha(g227SecondRaw),
              cohortStatus:
                "NEW_TWO_SOURCE_SYNTHETIC_AUTHORED_NOT_INDEPENDENT_GOLD",
            }
          : {}),
        model: native.model,
        modelDigestSha256: native.modelDigestSha256,
        codeCommitSha: native.codeCommitSha,
        casesSha256: sha(
          JSON.stringify(
            cases.map((x) => [x.id, x.q, x.language, x.authorExpectation]),
          ),
        ),
        cohortStatus: g227RealTwoSource
          ? "NEW_TWO_SOURCE_SYNTHETIC_AUTHORED_NOT_INDEPENDENT_GOLD"
          : newFamily
            ? "FROZEN_UNSEEN_SYNTHETIC_FILTER_FAMILY_AUTHOR_LABELS_NOT_INDEPENDENT_GOLD"
            : "SAME_EXPOSED_G26_SOURCE_AUTHOR_LABELS_NOT_INDEPENDENT_GOLD",
        independentSemanticGold: false,
        fullClaimEntailmentVerified: false,
        productionAdmission: false,
        releaseGateAccepted: false,
        rows,
      };
      const file = path.resolve(
        import.meta.dirname,
        g241ClausePriority
          ? "../../../reports/local/s2-g80-pipeline-20261108/G241-CLAUSE-PRIORITY-E5-QWEN-20261109.json"
          : g232ClauseCoverage
            ? "../../../reports/local/s2-g80-pipeline-20261108/G232-CLAUSE-COVERAGE-E5-QWEN-20261109.json"
            : g230GuidedMultisource
              ? "../../../reports/local/s2-g80-pipeline-20261108/G230-GUIDED-E5-MULTISOURCE-QWEN-20261109.json"
              : g228SourceE5
                ? "../../../reports/local/s2-g80-pipeline-20261108/G228-E5-REAL-TWO-SOURCE-QWEN-20261109.json"
                : g227RealTwoSource
                  ? "../../../reports/local/s2-g80-pipeline-20261108/G227-REAL-TWO-SOURCE-QWEN-20261109.json"
                  : g222RequestScopedReader
                    ? "../../../reports/local/s2-g80-pipeline-20261108/G222-REQUEST-SCOPED-CONTEXT-READER-20261109.json"
                    : g218ReaderDeferred
                      ? "../../../reports/local/s2-g80-pipeline-20261108/G218-DEFERRED-CONTEXT-READER-20261109.json"
                      : g217ContextPhases
                        ? "../../../reports/local/s2-g80-pipeline-20261108/G217-CONTEXT-PHASES-20261109.json"
                        : g214ParallelReader
                          ? "../../../reports/local/s2-g80-pipeline-20261108/G214-PARALLEL-READER-PHASES-20261109.json"
                          : g211PhaseAttribution
                            ? "../../../reports/local/s2-g80-pipeline-20261108/G211-CONTEXT-CUSTODY-WRITER-PHASES-20261109.json"
                            : g207FamilyCompactCodes
                              ? "../../../reports/local/s2-g80-pipeline-20261108/G207-COMPACT-CODES-NEW-SOURCE-FAMILY-20261109.json"
                              : g205CompactNative
                                ? "../../../reports/local/s2-g80-pipeline-20261108/G205-COMPACT-SOURCE-WRITER-20261109.json"
                                : g197ClaimsOnly
                                  ? "../../../reports/local/s2-g80-pipeline-20261108/G197-CLAIMS-ONLY-SOURCE-20261109.json"
                                  : g193NewFamilyOrdered
                                    ? "../../../reports/local/s2-g80-pipeline-20261108/G193-NEW-FAMILY-STATEMENTS-FIRST-20261109.json"
                                    : g192NewFamilyBaseline
                                      ? "../../../reports/local/s2-g80-pipeline-20261108/G192-NEW-FAMILY-CANONICAL-BASELINE-20261109.json"
                                      : g190CombinedCanonical
                                        ? "../../../reports/local/s2-g80-pipeline-20261108/G190-BUILT-GUIDED-STATEMENTS-FIRST-20261109.json"
                                        : g187BuiltStatementsFirst
                                          ? "../../../reports/local/s2-g80-pipeline-20261108/G187-BUILT-STATEMENTS-FIRST-20261109.json"
                                          : g184StatementsFirst
                                            ? "../../../reports/local/s2-g80-pipeline-20261107/G184-SOURCE-MULTI-STATEMENTS-FIRST-20261109.json"
                                            : g181GuidedCanonical
                                              ? "../../../reports/local/s2-g80-pipeline-20261107/G181-SOURCE-MULTI-GUIDED-CANONICAL-20261108.json"
                                              : canonical
                                                ? "../../../reports/local/s2-g80-pipeline-20261107/G174-SOURCE-MULTI-CANONICAL-20261108.json"
                                                : g177DuplicatedReplay
                                                  ? "../../../reports/local/s2-g80-pipeline-20261107/G177-SOURCE-MULTI-DUPLICATED-DIAG-20261108.json"
                                                  : "../../../reports/local/s2-g80-pipeline-20261107/G175-SOURCE-MULTI-DUPLICATED-20261108.json",
      );
      await writeFile(file, JSON.stringify(receipt, null, 2) + "\n", {
        flag: "wx",
        encoding: "utf8",
      });
      expect(rows).toHaveLength(cases.length);
      if (g222RequestScopedReader) {
        expect(requestScopeControl).toEqual({
          noHeaderNormalReader: true,
          invalidHeaderDenied: true,
        });
      }
      if (contextPhaseEval) {
        const expected = [
          "AUTHORIZE_SCOPE",
          "PLAN_INDEX",
          "RETRIEVE",
          "ANSWERABILITY",
          "CONFLICT_CONTEXT",
          "SOURCE_DISCOVERY",
          "SOURCE_READER",
          "PACKET_BUILD",
          "REVALIDATE",
          "PERSIST",
        ];
        for (const row of rows) {
          const stages = row.privateContextStages as Array<{
            stage: string;
            elapsedMs: number;
          }>;
          expect(stages.map((x) => x.stage)).toEqual(expected);
          expect(
            stages.every(
              (x) => Number.isSafeInteger(x.elapsedMs) && x.elapsedMs >= 0,
            ),
          ).toBe(true);
          expect((row.contextHttpMs as number) + 2000).toBeGreaterThanOrEqual(
            stages.reduce((sum, x) => sum + x.elapsedMs, 0),
          );
        }
        expect(JSON.stringify(rows)).not.toContain("Intro line");
        expect(JSON.stringify(rows)).not.toContain("Closing line");
        if (g227RealTwoSource) {
          expect(JSON.stringify(rows)).not.toContain(sourceBody);
          expect(JSON.stringify(rows)).not.toContain(g227SecondBody);
        }
      }
      expect(rows.every((x) => x.contextHttp === 200)).toBe(true);
      expect(rows.every((x) => x.publicSourceOrAnswerLeak === false)).toBe(
        true,
      );
      expect(rows.some((x) => x.sourceProjectionBound === true)).toBe(true);
      if (g227RealTwoSource) {
        for (const row of rows) {
          const isPositive =
            row.authorExpectation !== "NOT_SUPPORTED_BY_SOURCE";
          if (isPositive) {
            expect(row.sourceProjectionBound).toBe(true);
            expect(row.writerHttp).toBe(200);
            expect(row.writerStatus).toBe(
              "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
            );
            expect(row.claims).toBeGreaterThan(0);
            expect(row.citationBound).toBe(true);
          } else if (row.sourceProjectionBound) {
            expect(row.writerStatus).toBe("SOURCE_WRITER_ABSTAINED");
            expect(row.abstained).toBe(true);
          } else {
            expect(row.writerHttp).toBeNull();
          }
          if (row.authorExpectation === "ANSWERABLE_MULTISOURCE") {
            expect(row.discoveredFirstSource).toBe(true);
            expect(row.discoveredSecondSource).toBe(true);
            expect(row.distinctCitationCount).toBeGreaterThanOrEqual(2);
            expect(row.crossDocumentAttributionAnchorsMatched).toBe(true);
          }
        }
      }
      for (const row of rows) {
        if (g207FamilyCompactCodes) {
          expect(row.sourceProjectionBound).toBe(row.id !== "en-other-entity");
          if (row.sourceProjectionBound && row.writerHttp === 200) {
            expect(
              row.authorExpectation === "ANSWERABLE"
                ? row.writerStatus === "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED" &&
                    row.claims > 0 &&
                    row.citationBound
                : row.writerStatus === "SOURCE_WRITER_ABSTAINED" &&
                    row.abstained === true,
            ).toBe(true);
          }
        }
        if (row.sourceProjectionBound) {
          expect(row.actorQuestionBound).toBe(true);
          expect(row.writerHttp).toBe(200);
          expect(row.requestContractMatched).toBe(true);
          if (g197ClaimsOnly) expect(row.claimsOnlyRequestObserved).toBe(true);
          if (
            g205CompactNative ||
            g207FamilyCompactCodes ||
            g211PhaseAttribution ||
            g214ParallelReader ||
            contextPhaseEval
          )
            expect(row.compactCtxObserved).toBe(true);
          if (g211PhaseAttribution || g214ParallelReader || contextPhaseEval) {
            expect(typeof row.contextHttpMs).toBe("number");
            expect(typeof row.custodyQueryMs).toBe("number");
            expect(typeof row.writerRouteMs).toBe("number");
            expect(typeof row.writerOutsideNativeProviderMs).toBe("number");
          }
          if (
            g184StatementsFirst ||
            g187BuiltStatementsFirst ||
            g190CombinedCanonical ||
            g193NewFamilyOrdered ||
            g205CompactNative ||
            g207FamilyCompactCodes ||
            g211PhaseAttribution ||
            g214ParallelReader ||
            contextPhaseEval
          )
            expect(row.canonicalStatementsFirst).toBe(true);
          if (g190CombinedCanonical || g230GuidedMultisource)
            expect(row.sourceFaithfulGuidanceObserved).toBe(true);
          expect(row.responseExactSchema).toBe(true);
        } else {
          expect(row.writerHttp).toBeNull();
        }
      }
    },
    450_000,
  );

  runG195(
    "G195 opt-in segmented identifier recall preserves SOURCE candidate custody",
    async () => {
      const url = process.env.DATABASE_URL ?? "";
      if (
        !url ||
        new URL(url).hostname !== "127.0.0.1" ||
        new URL(url).pathname !==
          (g200RequiredShortId
            ? "/akp_s2_g200_test_isolated"
            : g196SignedIdRecall
              ? "/akp_s2_g196_test_isolated"
              : "/akp_s2_g195_test_isolated") ||
        process.env.AKP_RAW_ENDPOINT !== "http://127.0.0.1:59012" ||
        process.env.AKP_RAW_BUCKET !==
          (g200RequiredShortId
            ? "s2-g200-source-lab"
            : g196SignedIdRecall
              ? "s2-g196-source-lab"
              : "s2-g195-source-lab") ||
        process.env.AKP_S2_SOURCE_SEGMENTED_ID_RECALL_EVAL_ENABLED !== "true" ||
        (g200RequiredShortId
          ? process.env.AKP_S2_SOURCE_CODE_REQUIRED_EVAL_ENABLED !== "true"
          : process.env.AKP_S2_SOURCE_CODE_REQUIRED_EVAL_ENABLED === "true") ||
        process.env.AKP_S2_SOURCE_DISCOVERY_SHADOW_ENABLED !== "true"
      )
        throw Error("G195_REFUSE_UNSAFE_ID_RECALL_LAB");
      const beforeWriter = writerCalls;
      const cases = [
        {
          id: "es-hyphenated-code",
          q: "¿Quién reemplazó el filtro ZF-19?",
          shouldDiscover: true,
        },
        {
          id: "en-existing-code",
          q: "Who installed filter ZF-18?",
          shouldDiscover: true,
        },
        {
          id: "es-wrong-hyphenated-code",
          q: "¿Quién reemplazó el filtro ZF-99?",
          shouldDiscover: false,
        },
        ...(g200RequiredShortId
          ? ([
              {
                id: "en-wrong-code-shared-terms",
                q: "Who installed filter ZF-21?",
                shouldDiscover: false,
              },
            ] as const)
          : []),
      ] as const;
      const rows: Array<{
        id: string;
        questionSha256: string;
        expectedCandidateOnly: boolean;
        actualBoundSource: boolean;
        contextHttp: number;
        contextStatus: unknown;
        candidateCount: number;
        candidateOnly: boolean;
        actorQuestionBound: boolean;
        publicSourceLeak: boolean;
      }> = [];
      for (const item of cases) {
        const response = await fetch(base + "/v1/context", {
          method: "POST",
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
            "Idempotency-Key": randomUUID() + "-" + randomUUID(),
          },
          body: JSON.stringify({
            query: item.q,
            spaceId,
            vaultId,
            vaultIds: [],
            federated: false,
            intent: "CONCEPTUAL",
            types: [],
            minimumTrust: "MACHINE_SUPPORTED",
            mode: "SOURCE_BACKED",
            limit: 6,
            packetMode: "FULL_CONTEXT_PACKET",
            contextLevel: "L2",
            maxTokens: 1200,
            reasoningMode: "DIRECT",
            includeSourceCandidates: true,
          }),
          signal: AbortSignal.timeout(35000),
        });
        const packet = (await response.json()) as Record<string, unknown>;
        const discovery = packet.sourceDiscovery as
          | {
              candidateOnly?: boolean;
              references?: Array<{
                sourceId?: string;
                sourceArtifactId?: string;
                sourceSha256?: string;
                vaultId?: string;
                candidateOnly?: boolean;
                canonicalKnowledge?: boolean;
              }>;
            }
          | undefined;
        const refs = discovery?.references ?? [];
        const actualBoundSource =
          refs.length === 1 &&
          refs[0]?.sourceId === sourceId &&
          refs[0]?.sourceArtifactId === artifactId &&
          refs[0]?.sourceSha256 === sha(raw) &&
          refs[0]?.vaultId === vaultId &&
          refs[0]?.candidateOnly === true &&
          refs[0]?.canonicalKnowledge === false;
        const id = typeof packet.packetId === "string" ? packet.packetId : null;
        const hash =
          typeof packet.packetHash === "string" ? packet.packetHash : null;
        let actorQuestionBound = false;
        if (id && hash) {
          const saved = await db.pool.query<{
            actor_id: string;
            packet_hash: string;
            packet: { query?: string };
          }>(
            "select actor_id,packet_hash,packet from context_packets where id=$1 and space_id=$2",
            [id, spaceId],
          );
          actorQuestionBound =
            saved.rowCount === 1 &&
            saved.rows[0]?.actor_id === userId &&
            saved.rows[0]?.packet_hash === hash &&
            saved.rows[0]?.packet?.query === item.q;
        }
        const publicJson = JSON.stringify(packet);
        rows.push({
          id: item.id,
          questionSha256: sha(item.q),
          expectedCandidateOnly: item.shouldDiscover,
          actualBoundSource,
          contextHttp: response.status,
          contextStatus: packet.status ?? null,
          candidateCount: refs.length,
          candidateOnly: discovery?.candidateOnly === true,
          actorQuestionBound,
          publicSourceLeak:
            publicJson.includes(sourceBody) || publicJson.includes(rawText),
        });
      }
      const receipt = {
        schema: g200RequiredShortId
          ? "akp.s2.g200.required-short-identifier-source-recall.v1"
          : g196SignedIdRecall
            ? "akp.s2.g196.opt-in-signed-identifier-lexeme-recall.v1"
            : "akp.s2.g195.opt-in-short-segmented-source-recall.v1",
        sourceSha256: sha(raw),
        sourceFamily: "UNSEEN_SYNTHETIC_FILTER_TWO_ACTORS_DATES",
        queryManifestSha256: sha(JSON.stringify(cases)),
        lexicalIntervention: g200RequiredShortId
          ? "REQUIRE_SHORT_SIGNED_IDENTIFIER_INSTEAD_OF_GENERIC_WORD_ALTERNATIVES"
          : g196SignedIdRecall
            ? "CONJUNCTIVE_HYPHENATED_SHORT_IDENTIFIER_SIGNED_SQL_LEXEME"
            : "CONJUNCTIVE_HYPHENATED_SHORT_IDENTIFIER_ANCHOR",
        sourceReadAclAndOriginalBoundUnchanged: true,
        writerInvocations: writerCalls - beforeWriter,
        independentSemanticGold: false,
        productionAdmission: false,
        releaseGateAccepted: false,
        rows,
      };
      const file = path.resolve(
        import.meta.dirname,
        g200RequiredShortId
          ? "../../../reports/local/s2-g80-pipeline-20261108/G200-REQUIRED-SHORT-ID-SOURCE-RECALL-20261109.json"
          : g196SignedIdRecall
            ? "../../../reports/local/s2-g80-pipeline-20261108/G196-OPTIN-SIGNED-ID-SOURCE-RECALL-20261109.json"
            : "../../../reports/local/s2-g80-pipeline-20261108/G195-OPTIN-SEGMENTED-ID-SOURCE-RECALL-20261109.json",
      );
      await writeFile(file, JSON.stringify(receipt, null, 2) + "\n", {
        encoding: "utf8",
        flag: "wx",
      });
      expect(rows).toHaveLength(g200RequiredShortId ? 4 : 3);
      for (const row of rows) {
        expect(row.contextHttp).toBe(200);
        expect(row.contextStatus).toBe("INSUFFICIENT_KNOWLEDGE");
        expect(row.candidateOnly).toBe(true);
        expect(row.actorQuestionBound).toBe(true);
        expect(row.publicSourceLeak).toBe(false);
        expect(row.actualBoundSource).toBe(row.expectedCandidateOnly);
        expect(row.candidateCount).toBe(row.expectedCandidateOnly ? 1 : 0);
      }
      expect(writerCalls).toBe(beforeWriter);
    },
    180_000,
  );
});
