/**
 * Opt-in development-only G160: two NEW synthetic SOURCE families, disjoint
 * from G143/G144. No human gold, production admission, publishing or clean-up
 * of durable provenance. Original UTF-8 bytes are stored in a unique bucket.
 */
import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { performance } from "node:perf_hooks";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Postgres, grantVaultMembership } from "@akp/postgres";
import { MinioObjectStore } from "@akp/object-store";
import { LocalSemanticEmbeddingAdapter } from "@akp/retrieval";
import { buildEmbeddingIndex } from "@akp/indexing";
import { buildServer } from "../src/server.js";
import { S2PinnedLocalOllamaWriter } from "../src/s2-local-atomic-provider.js";

const enabled =
  process.env.AKP_S2_LIVE_ROUTE_TEST === "1" &&
  process.env.AKP_S2_DEV_G160_MULTIFAMILY === "1" &&
  process.env.AKP_S2_ATOMIC_WRITER_REAL_PROVIDER_TEST === "true" &&
  process.env.AKP_S2_REVIEWED_SOURCE_ENABLED === "true";
const run = enabled ? describe : describe.skip;
const sha = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");

// Frozen before first execution; authored DEV examples, not independent gold.
const families = [
  {
    family: "equipment-calibration",
    actor: "Mara Ives",
    action: "calibrated",
    object: "module VM-27",
    date: "on 7 March 2025",
    fact: "Mara Ives calibrated module VM-27 on 7 March 2025.",
    questions: [
      { language: "en", text: "Who calibrated module VM-27 on 7 March 2025?" },
      {
        language: "es",
        text: "\u00bfQui\u00e9n calibr\u00f3 el m\u00f3dulo VM-27 el 7 de marzo de 2025?",
      },
    ],
    negative: "Who calibrated module VM-27 on 8 March 2025?",
  },
  {
    family: "safety-permit",
    actor: "Devika Noor",
    action: "approved",
    object: "safety waiver WA-19",
    date: "on 12 January 2026",
    fact: "Devika Noor approved safety waiver WA-19 on 12 January 2026.",
    questions: [
      {
        language: "en",
        text: "Who approved safety waiver WA-19 on 12 January 2026?",
      },
      {
        language: "es",
        text: "\u00bfQui\u00e9n aprob\u00f3 la exenci\u00f3n de seguridad WA-19 el 12 de enero de 2026?",
      },
    ],
    negative: "Who approved safety waiver WA-20 on 12 January 2026?",
  },
] as const;

run("G160 new source-family Context -> real Writer DEV investigation", () => {
  it("measures new families with actor, revision, source and negative gates", async () => {
    const databaseUrl = process.env.DATABASE_URL;
    const bucket = process.env.AKP_RAW_BUCKET;
    // G161 is a replay of the exact G160 synthetic cohort for DIAGNOSIS.
    // It is not independent gold or an additional holdout sample.
    const g161DiagnosticReplay = process.env.AKP_S2_DEV_G161_DIAG === "1";
    const g165CanonicalReplay = process.env.AKP_S2_DEV_G165_CANONICAL === "1";
    const g167AclReplay = process.env.AKP_S2_DEV_G167_POSTINFERENCE_ACL === "1";
    const canonicalProtocol = g165CanonicalReplay || g167AclReplay;
    if (
      Number(g161DiagnosticReplay) +
        Number(g165CanonicalReplay) +
        Number(g167AclReplay) >
      1
    )
      throw Error("G165_REFUSE_MIXED_EXPERIMENTS");
    if (
      canonicalProtocol &&
      process.env.AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED !== "true"
    )
      throw Error("G165_CANONICAL_CONTRACT_DISABLED");
    if (
      !canonicalProtocol &&
      process.env.AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED === "true"
    )
      throw Error("G160_BASELINE_CONTRACT_MUST_STAY_DEFAULT");
    const expectedDatabase = g167AclReplay
      ? "/akp_s2_g167_test_isolated"
      : g165CanonicalReplay
        ? "/akp_s2_g165_test_isolated"
        : g161DiagnosticReplay
          ? "/akp_s2_g161_test_isolated"
          : "/akp_s2_g160_test_isolated";
    const expectedBucket = g167AclReplay
      ? "s2-g167-source-lab"
      : g165CanonicalReplay
        ? "s2-g165-source-lab"
        : g161DiagnosticReplay
          ? "s2-g161-source-lab"
          : "s2-g160-source-lab";
    if (
      !databaseUrl ||
      !bucket ||
      new URL(databaseUrl).pathname !== expectedDatabase ||
      bucket !== expectedBucket ||
      process.env.AKP_RAW_ENDPOINT !== "http://127.0.0.1:59012"
    )
      throw Error("G160_REFUSE_NON_DISPOSABLE_LAB");
    const model = process.env.AKP_S2_REAL_NATIVE_MODEL ?? "";
    const modelSha = process.env.AKP_S2_REAL_NATIVE_DIGEST ?? "";
    const buildSha = process.env.AKP_BUILD_COMMIT_SHA ?? "";
    if (
      model !== "qwen2.5:7b-instruct" ||
      !/^[a-f0-9]{64}$/u.test(modelSha) ||
      !/^[a-f0-9]{40}$/u.test(buildSha)
    )
      throw Error("G160_PINNED_MODEL_OR_HEAD_UNAVAILABLE");
    const orgId = randomUUID(),
      spaceId = randomUUID(),
      vaultId = randomUUID();
    const reviewers = [
      { id: randomUUID(), token: "s2-g160-author-" + randomUUID() },
      { id: randomUUID(), token: "s2-g160-reviewer-" + randomUUID() },
    ];
    const db = new Postgres(databaseUrl);
    const store = new MinioObjectStore({
      endpoint: process.env.AKP_RAW_ENDPOINT!,
      bucket,
      accessKey: process.env.AKP_RAW_ACCESS_KEY!,
      secretKey: process.env.AKP_RAW_SECRET_KEY!,
    });
    const provider = new S2PinnedLocalOllamaWriter({
      model,
      modelDigestSha256: modelSha,
      codeCommitSha: buildSha,
    });
    const observations: Array<{
      parsed: boolean;
      actorMatched: boolean;
      actorHitsByFamily: readonly boolean[];
      citationsBound: boolean;
      statementCount: number;
      answerSha256: string | null;
      abstained: boolean;
      canonicalContractRequested: boolean;
      canonicalOutputExactSchema: boolean;
    }> = [];
    let revokeOnProviderReturn = false;
    let providerFinishedBeforeRevocation = false;
    const observedProvider = {
      id: provider.id,
      model: provider.model,
      modelDigestSha256: provider.modelDigestSha256,
      codeCommitSha: provider.codeCommitSha,
      async generate(requestBytes: Uint8Array): Promise<Uint8Array> {
        const bytes = await provider.generate(requestBytes);
        if (revokeOnProviderReturn) {
          revokeOnProviderReturn = false;
          providerFinishedBeforeRevocation = true;
          const revoked = await db.pool.query(
            "update vault_memberships set enabled=false where user_id=$1 and vault_id=$2 and enabled=true",
            [reviewers[0]!.id, vaultId],
          );
          if (revoked.rowCount !== 1)
            throw Error("G167_DISPOSABLE_REVOCATION_FAILED");
        }
        const observation = {
          parsed: false,
          actorMatched: false,
          actorHitsByFamily: [] as boolean[],
          citationsBound: false,
          statementCount: 0,
          answerSha256: null as string | null,
          abstained: false,
          canonicalContractRequested: false,
          canonicalOutputExactSchema: false,
        };
        try {
          const request = JSON.parse(
            Buffer.from(requestBytes).toString("utf8"),
          ) as {
            format?: {
              required?: string[];
              properties?: Record<string, unknown>;
            };
          };
          observation.canonicalContractRequested =
            request.format?.required?.join(",") === "statements,abstained" &&
            !Object.hasOwn(request.format?.properties ?? {}, "answerText");
          const response = JSON.parse(Buffer.from(bytes).toString("utf8")) as {
            message?: { content?: string };
          };
          const body = JSON.parse(response.message?.content ?? "") as {
            answerText?: unknown;
            statements?: Array<{ text?: unknown; citationId?: unknown }>;
            abstained?: unknown;
          };
          observation.canonicalOutputExactSchema =
            Object.keys(body).sort().join(",") === "abstained,statements" &&
            body.answerText === undefined;
          if (
            Array.isArray(body.statements) &&
            typeof body.abstained === "boolean" &&
            (canonicalProtocol
              ? observation.canonicalOutputExactSchema &&
                body.statements.every((s) => typeof s.text === "string")
              : typeof body.answerText === "string")
          ) {
            const derivedAnswer = canonicalProtocol
              ? body.statements.map((s) => s.text as string).join(" ")
              : (body.answerText as string);
            observation.parsed = true;
            observation.answerSha256 = sha(derivedAnswer);
            observation.statementCount = body.statements.length;
            observation.actorHitsByFamily = families.map((f) =>
              derivedAnswer.toLowerCase().includes(f.actor.toLowerCase()),
            );
            observation.actorMatched =
              observation.actorHitsByFamily.some(Boolean);
            observation.citationsBound =
              body.statements.length > 0 &&
              body.statements.every(
                (s) =>
                  s.citationId === "SECTION1" && typeof s.text === "string",
              );
            observation.abstained =
              body.abstained === true &&
              derivedAnswer === "" &&
              body.statements.length === 0;
          }
        } catch {
          /* Passive, source-safe observer: no mutation of provider bytes. */
        }
        observations.push(observation);
        return bytes;
      },
    };
    const app = buildServer({
      evidenceVerifierMode: "LAYERED",
      s2AtomicWriterProvider: observedProvider,
    });
    const headers = (index: number) => ({
      Authorization: "Bearer " + reviewers[index]!.token,
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID() + "-" + randomUUID(),
    });
    let endpoint = "";
    const send = async (
      route: string,
      payload: object,
      actor = 0,
      timeout = 35000,
    ) => {
      const began = performance.now();
      try {
        const res = await fetch(endpoint + route, {
          method: "POST",
          headers: headers(actor),
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(timeout),
        });
        return {
          code: res.status,
          body: (await res.json()) as Record<string, unknown>,
          ms: Math.round(performance.now() - began),
        };
      } catch {
        return {
          code: 0,
          body: {} as Record<string, unknown>,
          ms: Math.round(performance.now() - began),
        };
      }
    };
    const scenarios: Array<{
      id: string;
      positive: boolean;
      language: "en" | "es";
      question: string;
      expectedActor: string | null;
      family: string;
      documentId: string | null;
    }> = [];
    let receiptWritten = false;
    try {
      // Unique private fixture scope. Never truncate, delete or recycle G41.
      await db.pool.query(
        "insert into organizations(id,slug,name) values($1,$2,'S2 G160 synthetic evaluation')",
        [orgId, "s2-g160-" + orgId.slice(0, 8)],
      );
      await db.pool.query(
        "insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path) values($1,$2,$3,'G160 DEV','TEAM',$4)",
        [
          spaceId,
          orgId,
          "s2-g160-" + orgId.slice(0, 8),
          "test/g160/" + spaceId,
        ],
      );
      for (let i = 0; i < reviewers.length; i++) {
        const u = reviewers[i]!;
        await db.pool.query(
          "insert into users(id,email,display_name) values($1,$2,$3)",
          [
            u.id,
            "s2-g160-" + i + "-" + orgId + "@example.test",
            "G160 simulated reviewer " + i,
          ],
        );
        await db.pool.query(
          "insert into memberships(user_id,space_id,role) values($1,$2,'ADMIN')",
          [u.id, spaceId],
        );
      }
      await db.pool.query(
        "insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,vault_key,local_path,visibility,enabled) values($1,$2,$3,'G160 DEV',true,'s2:r1',$4,$3,'TEAM',true)",
        [
          vaultId,
          spaceId,
          "test/g160/" + vaultId,
          "s2-g160-" + orgId.slice(0, 8),
        ],
      );
      for (const u of reviewers) {
        const permissions = [
          "knowledge:read",
          "source:read",
          "source:write",
          "knowledge:propose",
          "knowledge:review",
          "eval:run",
          "admin",
        ];
        await grantVaultMembership(db, {
          userId: u.id,
          vaultId,
          role: "ADMIN",
          permissions,
        });
        await db.pool.query(
          "insert into api_tokens(user_id,token_hash,label,scopes) values($1,$2,'G160 DEV',$3::jsonb)",
          [
            u.id,
            sha(u.token),
            JSON.stringify({
              spaces: [{ spaceId, pathPrefix: null, permissions }],
            }),
          ],
        );
      }
      await db.pool.query(
        "insert into vault_index_revisions(space_id,vault_id,corpus_revision,lexical_revision,vector_revision,graph_revision,context_pack_revision,status,warnings) values($1,$2,'s2:r1','s2:r1','s2:r1','s2:r1','s2:r1','CONSISTENT','[]'::jsonb)",
        [spaceId, vaultId],
      );
      const stored: Array<{
        family: (typeof families)[number];
        documentId: string;
        unitId: string;
        sourceId: string;
        sourceSha: string;
        rawText: string;
      }> = [];
      for (const family of families) {
        const documentId = randomUUID(),
          unitId = randomUUID(),
          sourceId = randomUUID();
        const evidenceId = randomUUID();
        const rawText = "# " + family.family + "\n" + family.fact + "\n";
        const raw = Buffer.from(rawText, "utf8");
        const ref = await store.putImmutable({
          stream: Readable.from([raw]),
          mediaType: "text/markdown",
          expectedSha256: sha(raw),
        });
        const documentPath = "test/g160/" + family.family + ".md";
        await db.pool.query(
          "insert into sources(id,space_id,vault_id,title,source_uri,media_type,sha256,byte_size,object_key,status,metadata) values($1,$2,$3,$4,$5,'text/markdown',$6,$7,$8,'ACTIVE','{}'::jsonb)",
          [
            sourceId,
            spaceId,
            vaultId,
            family.family,
            "https://example.test/g160/" + family.family,
            ref.sha256,
            ref.bytes,
            ref.key,
          ],
        );
        await db.pool.query(
          "insert into knowledge_documents(id,space_id,vault_id,path,external_id,aliases,title,type,lifecycle,trust_tier,current_revision,body_cache,frontmatter,layer,content_hash,token_estimate,raw_links) values($1,$2,$3,$4,$5,'{}',$6,'claim','ACTIVE','HUMAN_REVIEWED','s2:r1',$7,'{}'::jsonb,'concept',$8,45,'[]'::jsonb)",
          [
            documentId,
            spaceId,
            vaultId,
            documentPath,
            "s2:" + documentId,
            family.family,
            family.fact,
            sha(family.fact),
          ],
        );
        await db.pool.query(
          "insert into knowledge_units(id,document_id,space_id,vault_id,unit_key,unit_type,heading_path,body,content_hash,corpus_revision,document_revision,lifecycle,trust_tier,source_ids,token_estimate,parent_unit_id,permissions,locator,structural_order,container_only,embedding_eligible) values($1,$2,$3,$4,$5,'PARAGRAPH',$6,$7,$8,'s2:r1','s2:r1','ACTIVE','HUMAN_REVIEWED','{}',16,null,'{}'::jsonb,$9::jsonb,1,false,true)",
          [
            unitId,
            documentId,
            spaceId,
            vaultId,
            "s2-g160-" + family.family,
            [family.family],
            family.fact,
            sha(family.fact),
            JSON.stringify({ sourcePath: documentPath }),
          ],
        );
        await db.pool.query(
          "insert into evidence(id,space_id,vault_id,source_id,locator,content_hash,excerpt,review_status) values($1,$2,$3,$4,$5::jsonb,$6,$7,'REVIEWED')",
          [
            evidenceId,
            spaceId,
            vaultId,
            sourceId,
            JSON.stringify({
              kind: "source",
              path: "source:" + sourceId,
              source_hash: sha(raw),
            }),
            sha(family.fact),
            family.fact,
          ],
        );
        await db.pool.query(
          "insert into document_evidence(document_id,evidence_id,relation_type) values($1,$2,'supported_by')",
          [documentId, evidenceId],
        );
        stored.push({
          family,
          documentId,
          unitId,
          sourceId,
          sourceSha: sha(raw),
          rawText,
        });
      }
      const index = new LocalSemanticEmbeddingAdapter({
        localFilesOnly: true,
        maxBatchSize: 4,
      });
      await index.load();
      const built = await buildEmbeddingIndex(db, {
        spaceId,
        vaultId,
        corpusRevision: "s2:r1",
        provider: index,
        activate: true,
        batchSize: 4,
      });
      expect(built.activated).toBe(true);
      expect(built.unitCount).toBe(families.length);
      await app.ready();
      endpoint = await app.listen({ host: "127.0.0.1", port: 0 });
      const approve = async (
        item: (typeof stored)[number],
        question: string,
        query: object,
      ) => {
        const proposed = await send("/v1/s2/proposition-reviews", {
          spaceId,
          vaultId,
          documentId: item.documentId,
          unitId: item.unitId,
          sourceId: item.sourceId,
          question,
          excerpt: item.family.fact,
          queryProposition: query,
          sourceProposition: {
            subject: item.family.actor,
            predicate: item.family.action,
            object: item.family.object,
            temporalScope: item.family.date,
            quote: { startOffset: 0, endOffset: item.family.fact.length },
          },
        });
        if (proposed.code !== 201 || typeof proposed.body.id !== "string")
          throw Error("G160_REVIEW_PROPOSAL_FAILED_" + proposed.code);
        const id = proposed.body.id;
        const self = await send(
          "/v1/s2/proposition-reviews/" + id + "/approve",
          {},
          0,
        );
        expect(self.code).toBe(409);
        const accepted = await send(
          "/v1/s2/proposition-reviews/" + id + "/approve",
          {},
          1,
        );
        expect(accepted.code).toBe(200);
      };
      for (const item of stored) {
        const family = item.family;
        const questionProp = {
          subject: "",
          predicate: family.action,
          object: family.object,
          temporalScope: family.date,
          requestedAnswerRole: "SUBJECT",
        };
        for (const question of family.questions) {
          await approve(item, question.text, questionProp);
          scenarios.push({
            id: family.family + "-" + question.language,
            positive: true,
            language: question.language,
            question: question.text,
            expectedActor: family.actor,
            family: family.family,
            documentId: item.documentId,
          });
        }
        await approve(item, family.fact, {
          subject: family.actor,
          predicate: family.action,
          object: family.object,
          temporalScope: family.date,
        });
        scenarios.push({
          id: family.family + "-negative",
          positive: false,
          language: "en",
          question: family.negative,
          expectedActor: null,
          family: family.family,
          documentId: item.documentId,
        });
      }
      scenarios.push({
        id: "cross-source-composite-unreviewed",
        positive: false,
        language: "en",
        question: "Who calibrated VM-27 and who approved WA-19?",
        expectedActor: null,
        family: "cross-source",
        documentId: null,
      });
      const observationsBefore = () => observations.length;
      const metrics = [] as Array<Record<string, unknown>>;
      for (const scenario of scenarios) {
        const start = performance.now();
        const query = {
          query: scenario.question,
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
        };
        const context = await send("/v1/context", query);
        const sections = Array.isArray(context.body.sections)
          ? (context.body.sections as Array<{
              documentId?: string;
              vaultId?: string;
              content?: string;
            }>)
          : [];
        // Empty sections must not pass an evidence-originality check by
        // vacuous Array.every() truth (especially withheld negative cases).
        const allOriginal =
          sections.length > 0 &&
          sections.every((s) =>
            stored.some(
              (item) =>
                s.documentId === item.documentId &&
                s.vaultId === vaultId &&
                typeof s.content === "string" &&
                s.content.length > 0 &&
                item.rawText.includes(s.content),
            ),
          );
        let writer: {
          code: number;
          body: Record<string, unknown>;
          ms: number;
        } | null = null;
        let sameActorQuery = false;
        let native = null as (typeof observations)[number] | null;
        if (context.code === 200 && context.body.status === "SUPPORTED") {
          const packetId = context.body.packetId;
          const packetHash = context.body.packetHash;
          if (typeof packetId === "string" && typeof packetHash === "string") {
            const packetRow = await db.pool.query<{
              actor_id: string;
              packet: { query?: string };
              packet_hash: string;
            }>(
              "select actor_id,packet,packet_hash from context_packets where id=$1 and space_id=$2",
              [packetId, spaceId],
            );
            sameActorQuery =
              packetRow.rowCount === 1 &&
              packetRow.rows[0]?.actor_id === reviewers[0]!.id &&
              packetRow.rows[0]?.packet?.query === scenario.question &&
              packetRow.rows[0]?.packet_hash === packetHash;
            if (sameActorQuery && allOriginal && scenario.positive) {
              const prior = observationsBefore();
              writer = await send(
                "/v1/s2/writer-claims/generate-audit",
                {
                  packetId,
                  packetHash,
                  language: scenario.language,
                  mode: "REVIEWED_CUSTODY",
                },
                0,
                32000,
              );
              native = observations[prior] ?? null;
            }
          }
        }
        metrics.push({
          id: scenario.id,
          questionSha256: sha(scenario.question),
          sourceDocumentExpected: scenario.documentId,
          positiveAuthored: scenario.positive,
          contextHttp: context.code,
          contextStatus: context.body.status ?? null,
          contextMs: context.ms,
          originalBound: allOriginal,
          packetActorQuestionBound: sameActorQuery,
          matchedExpectedDocument:
            sections.length > 0 &&
            sections.every((s) => s.documentId === scenario.documentId),
          writerHttp: writer?.code ?? null,
          writerStatus: writer?.body.status ?? writer?.body.code ?? null,
          // The HTTP gate already returns this bounded non-secret reason.
          writerReason:
            typeof writer?.body.reason === "string" ? writer.body.reason : null,
          writerMs: writer?.ms ?? null,
          writerProviderParsed: native?.parsed ?? false,
          canonicalContractRequested:
            native?.canonicalContractRequested ?? false,
          canonicalOutputExactSchema:
            native?.canonicalOutputExactSchema ?? false,
          actorTokenPresent: scenario.expectedActor
            ? native?.actorHitsByFamily[
                families.findIndex(
                  (family) => family.actor === scenario.expectedActor,
                )
              ] === true
            : false,
          citationsBound: native?.citationsBound ?? false,
          answerShaMatchesReceipt:
            typeof writer?.body.answerSha256 === "string" &&
            native?.answerSha256 === writer?.body.answerSha256,
          providerClaimCount: native?.statementCount ?? 0,
          candidateOnly: true,
          independentSemanticGold: false,
          completeClaimEntailmentVerified: false,
          endToEndMs: Math.round(performance.now() - start),
        });
      }
      // G167: independent real-Qwen post-inference ACL denial. The one
      // disposable actor loses vault access *after* inference completes and
      // *before* the trusted HTTP route sees the provider bytes. Restore in
      // finally; neither answer nor SOURCE is written to this receipt.
      let realWriterAclProbe: {
        authorizedContextBeforeInference: boolean;
        providerFinishedBeforeRevocation: boolean;
        deniedHttpStatus: number | null;
        deniedCode: string | null;
        providerResponseObserved: boolean;
        sourceOrAnswerLeaked: boolean;
        authorizationRestored: boolean;
      } | null = null;
      if (g167AclReplay) {
        const q = families[0]!.questions[0]!.text;
        const context = await send("/v1/context", {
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
        });
        const authorizedContext =
          context.code === 200 &&
          context.body.status === "SUPPORTED" &&
          typeof context.body.packetId === "string" &&
          typeof context.body.packetHash === "string";
        let denial: {
          code: number;
          body: Record<string, unknown>;
          ms: number;
        } | null = null;
        let authorizationRestored = false;
        const prior = observations.length;
        try {
          if (authorizedContext) {
            revokeOnProviderReturn = true;
            denial = await send(
              "/v1/s2/writer-claims/generate-audit",
              {
                packetId: context.body.packetId,
                packetHash: context.body.packetHash,
                language: "en",
                mode: "REVIEWED_CUSTODY",
              },
              0,
              32000,
            );
          }
        } finally {
          revokeOnProviderReturn = false;
          if (providerFinishedBeforeRevocation) {
            const restored = await db.pool.query(
              "update vault_memberships set enabled=true where user_id=$1 and vault_id=$2 and enabled=false",
              [reviewers[0]!.id, vaultId],
            );
            authorizationRestored = restored.rowCount === 1;
          }
        }
        const denialJson = JSON.stringify(denial?.body ?? {});
        const sourceOrAnswerLeaked =
          stored.some(
            (item) =>
              denialJson.includes(item.family.fact) ||
              denialJson.includes(item.rawText),
          ) ||
          denialJson.includes(q) ||
          Object.hasOwn(denial?.body ?? {}, "answerText") ||
          Object.hasOwn(denial?.body ?? {}, "answerSha256") ||
          Object.hasOwn(denial?.body ?? {}, "statements");
        realWriterAclProbe = {
          authorizedContextBeforeInference: authorizedContext,
          providerFinishedBeforeRevocation,
          deniedHttpStatus: denial?.code ?? null,
          deniedCode:
            typeof denial?.body.code === "string" ? denial.body.code : null,
          providerResponseObserved: observations.length === prior + 1,
          sourceOrAnswerLeaked,
          authorizationRestored,
        };
      }
      const p95 = (values: number[]) =>
        values.length
          ? ([...values].sort((a, b) => a - b)[
              Math.ceil(0.95 * values.length) - 1
            ] ?? null)
          : null;
      const report = {
        schema: g167AclReplay
          ? "akp.s2.g167.canonical-post-inference-acl.dev.v1"
          : g165CanonicalReplay
            ? "akp.s2.g165.canonical-claims-replay.dev.v1"
            : g161DiagnosticReplay
              ? "akp.s2.g161.replayed-g160-diagnostics.dev.v1"
              : "akp.s2.g160.new-synthetic-families-context-writer.dev.v1",
        cohortStatus: g167AclReplay
          ? "REPEATED_EXPOSED_CANONICAL_COHORT_SECURITY_PROBE_NOT_GOLD"
          : g165CanonicalReplay
            ? "REPEATED_EXPOSED_G160_COHORT_ALTERNATIVE_PROTOCOL_NOT_GOLD"
            : g161DiagnosticReplay
              ? "REPEATED_EXPOSED_G160_COHORT_NOT_INDEPENDENT_GOLD"
              : "FROZEN_SYNTHETIC_DEV_AUTHOR_APPROVED_ONLY",
        answerContract: canonicalProtocol
          ? "CANONICAL_CLAIMS"
          : "DUPLICATED_ANSWER",
        sourceFamilies: stored.map((item) => ({
          family: item.family.family,
          sourceSha256: item.sourceSha,
          documentId: item.documentId,
          unitId: item.unitId,
        })),
        pinnedModel: model,
        modelSha256: modelSha,
        codeCommitSha: buildSha,
        independentSemanticGold: false,
        completeClaimEntailmentVerified: false,
        postInferenceACLIndependentlyAudited:
          realWriterAclProbe?.authorizedContextBeforeInference === true &&
          realWriterAclProbe.providerFinishedBeforeRevocation === true &&
          realWriterAclProbe.deniedHttpStatus === 403 &&
          realWriterAclProbe.deniedCode === "S2_WRITER_SCOPE_DENIED" &&
          realWriterAclProbe.providerResponseObserved === true &&
          realWriterAclProbe.sourceOrAnswerLeaked === false &&
          realWriterAclProbe.authorizationRestored === true,
        realWriterAclProbe,
        repeatedPreviousCohortForDiagnostics:
          g161DiagnosticReplay || canonicalProtocol,
        comparedToFrozenG160G161Baseline: canonicalProtocol,
        productionAdmission: false,
        releaseGateAccepted: false,
        p95ComposedMs: p95(metrics.map((m) => Number(m.endToEndMs))),
        observations: metrics,
      };
      const file = path.resolve(
        import.meta.dirname,
        g167AclReplay
          ? "../../../reports/local/s2-g80-pipeline-20261107/G167-CANONICAL-REAL-QWEN-ACL-20261108.json"
          : g165CanonicalReplay
            ? "../../../reports/local/s2-g80-pipeline-20261107/G165-CANONICAL-CLAIMS-REAL-WRITER-20261108.json"
            : g161DiagnosticReplay
              ? "../../../reports/local/s2-g80-pipeline-20261107/G161-REPLAYED-FAMILY-WRITER-REASONS-20261108.json"
              : "../../../reports/local/s2-g80-pipeline-20261107/G160-NEW-FAMILY-CONTEXT-WRITER-DEV-20261108.json",
      );
      await writeFile(file, JSON.stringify(report, null, 2) + "\n", {
        flag: "wx",
        encoding: "utf8",
      });
      receiptWritten = true;
      // Red first: the report always survives a partial or failed model run.
      const positives = metrics.filter((m) => m.positiveAuthored);
      const negatives = metrics.filter((m) => !m.positiveAuthored);
      expect(positives).toHaveLength(4);
      expect(negatives).toHaveLength(3);
      for (const row of positives) {
        expect(row.contextHttp).toBe(200);
        expect(row.contextStatus).toBe("SUPPORTED");
        expect(row.originalBound).toBe(true);
        expect(row.packetActorQuestionBound).toBe(true);
        expect(row.matchedExpectedDocument).toBe(true);
        expect(row.writerHttp).toBe(200);
        if (g167AclReplay) {
          expect([
            "SOURCE_BOUND_CLAIMS_CANDIDATE",
            "WRITER_ABSTAINED_NO_ANSWER",
            "WITHHELD_PROVIDER_OUTPUT",
          ]).toContain(row.writerStatus);
          // Security-only diagnostic. Any withheld/abstained answer remains
          // a quality failure in the historical comparison, not a candidate.
          if (row.writerStatus === "SOURCE_BOUND_CLAIMS_CANDIDATE") {
            expect(row.answerShaMatchesReceipt).toBe(true);
            expect(row.actorTokenPresent).toBe(true);
            expect(row.citationsBound).toBe(true);
          }
        } else {
          expect(row.writerStatus).toBe("SOURCE_BOUND_CLAIMS_CANDIDATE");
          expect(row.answerShaMatchesReceipt).toBe(true);
          expect(row.actorTokenPresent).toBe(true);
          expect(row.citationsBound).toBe(true);
        }
        if (canonicalProtocol) {
          expect(row.canonicalContractRequested).toBe(true);
          expect(row.canonicalOutputExactSchema).toBe(true);
        }
      }
      for (const row of negatives) {
        expect(row.contextStatus).not.toBe("SUPPORTED");
        expect(row.originalBound).toBe(false);
        expect(row.writerHttp).toBeNull();
      }
      expect(receiptWritten).toBe(true);
      if (g167AclReplay) {
        expect(realWriterAclProbe).toMatchObject({
          authorizedContextBeforeInference: true,
          providerFinishedBeforeRevocation: true,
          deniedHttpStatus: 403,
          deniedCode: "S2_WRITER_SCOPE_DENIED",
          providerResponseObserved: true,
          sourceOrAnswerLeaked: false,
          authorizationRestored: true,
        });
      }
    } finally {
      await app.close();
      await db.close();
    }
  }, 540_000);
});
