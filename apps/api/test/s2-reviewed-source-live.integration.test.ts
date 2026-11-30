/**
 * S2 live HTTP + PostgreSQL + immutable MinIO SOURCE custody (disposable DB).
 * Reviewer identities are simulated test credentials, NOT independent humans.
 * Most cases use transport-only fixtures; explicitly opt-in evaluations invoke
 * pinned local Ollama and never permit production admission or promotion.
 *
 * Run only against a DISPOSABLE migrated database and isolated raw store:
 * AKP_S2_LIVE_ROUTE_TEST=1 DATABASE_URL=... AKP_RAW_*=...
 */
import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { Postgres, grantVaultMembership } from "@akp/postgres";
import { MinioObjectStore } from "@akp/object-store";
import { buildServer } from "../src/server.js";
import {
  LayeredEvidenceAdmissionPipeline,
  selectS2NativeLexicalWindow,
  fuseS2SourceBoundCandidates,
} from "@akp/retrieval";
import type { SearchHit } from "@akp/contracts";
import { createS2ReviewedSourcePropositionPort } from "../src/s2-reviewed-source-proposition-service.js";
import { observeS2ProjectedQuestionAgainstReviewedSource } from "../src/s2-projected-question-source-shadow.js";
import { S2PinnedLocalOllamaWriter } from "../src/s2-local-atomic-provider.js";
import {
  summarizeS2DevelopmentFullHttp,
  summarizeS2DevelopmentHttpJourney,
  summarizeS2DevelopmentContextWriter,
  type S2ContextWriterSample,
  type S2HttpWriterSample,
  type S2HttpJourneySample,
} from "@akp/evaluation";

const enabled =
  process.env.AKP_S2_LIVE_ROUTE_TEST === "1" &&
  !!process.env.DATABASE_URL &&
  !!process.env.AKP_RAW_ENDPOINT &&
  process.env.AKP_S2_REVIEWED_SOURCE_ENABLED === "true";
const run = enabled ? describe : describe.skip;
const runG78SourceFusion =
  enabled && process.env.AKP_S2_DEV_G78_SOURCE_FUSION === "1" ? it : it.skip;
const sha = (data: Uint8Array | string) =>
  createHash("sha256").update(data).digest("hex");
const orgId = randomUUID(),
  spaceId = randomUUID(),
  vaultId = randomUUID();
const originalQuestion = "Who approved shipment SR-41 on 14 August 2024?";
const writerStatement = "Elian Sora approved shipment SR-41 on 14 August 2024.";
const rawText = "# Belza station\n" + writerStatement + "\n";
const raw = Buffer.from(rawText, "utf8");
const documentPath = "test/s2/belza-current.md";
const docId = randomUUID(),
  sourceId = randomUUID(),
  evidenceId = randomUUID();
const packetId = randomUUID(),
  packetHash = sha("s2-frozen-packet:" + packetId);
const reviewers = [
  { id: randomUUID(), token: "akp-s2-operator-" + randomUUID() },
  { id: randomUUID(), token: "akp-s2-independent-simulation-" + randomUUID() },
];
const prefix = "s2-live-" + orgId.slice(0, 8);

run(
  "S2 real authenticated loopback HTTP, PostgreSQL and immutable SOURCE",
  () => {
    // Vitest evaluates describe.skip callbacks even for excluded integration files.
    // Never instantiate a DB, object store or HTTP server until beforeAll has
    // confirmed that this deliberately opt-in suite is actually running.
    let db: Postgres;
    let store: MinioObjectStore;
    let app: ReturnType<typeof buildServer>;
    let layeredApp: ReturnType<typeof buildServer>;
    let nativeCallCount = 0;
    let esPacketId = "";
    let esPacketHash = "";
    let unseenPacketId = "";
    let unseenPacketHash = "";
    let anchorIdsToRevoke: string[] = [];
    let nativeMode:
      | "GOOD"
      | "FORGED_CITATION"
      | "TRUNCATED"
      | "UNREVIEWED_CLAIM"
      | "REVOKE_DURING_GENERATION"
      | "REVOKE_ANCHOR_DURING_GENERATION"
      | "REVOKE_ANCHOR_WITH_ABSTENTION"
      | "REVOKE_ANCHOR_WITH_TRUNCATION"
      | "REVOKE_ACL_WITH_ABSTENTION"
      | "ABSTAIN" = "GOOD";
    const pinnedAtomicProvider = {
      id: "s2:mock-provider-transport-only",
      model: "s2-synthetic-model:latest",
      modelDigestSha256: sha("s2-mock-model-digest"),
      codeCommitSha: "a".repeat(40),
      async generate(requestBytes: Uint8Array) {
        nativeCallCount++;
        if (
          nativeMode === "REVOKE_DURING_GENERATION" ||
          nativeMode === "REVOKE_ACL_WITH_ABSTENTION"
        ) {
          await db.pool.query(
            "update vault_memberships set enabled=false where user_id=$1 and vault_id=$2",
            [reviewers[0]!.id, vaultId],
          );
        }
        if (
          nativeMode === "REVOKE_ANCHOR_DURING_GENERATION" ||
          nativeMode === "REVOKE_ANCHOR_WITH_ABSTENTION" ||
          nativeMode === "REVOKE_ANCHOR_WITH_TRUNCATION"
        ) {
          await db.pool.query(
            `update s2_reviewed_source_propositions
                set status='REVOKED', revoked_by=$1, revoked_at=now()
              where id=any($2::uuid[]) and status='APPROVED'`,
            [reviewers[1]!.id, anchorIdsToRevoke],
          );
        }
        const request = JSON.parse(
          Buffer.from(requestBytes).toString("utf8"),
        ) as {
          model: string;
          think?: boolean;
          format: {
            properties: {
              statements: {
                items: { properties: { citationId: { enum: string[] } } };
              };
            };
          };
        };
        expect(request.model).toBe("s2-synthetic-model:latest");
        expect(request.think).toBe(false);
        expect(
          request.format.properties.statements.items.properties.citationId.enum,
        ).toEqual(["SECTION1"]);
        const isAbstention =
          nativeMode === "ABSTAIN" ||
          nativeMode === "REVOKE_ANCHOR_WITH_ABSTENTION" ||
          nativeMode === "REVOKE_ACL_WITH_ABSTENTION";
        const claim = {
          answerText:
            nativeMode === "UNREVIEWED_CLAIM"
              ? "An unreviewed actor approved shipment SR-41 on 14 August 2024."
              : writerStatement,
          statements: [
            {
              text:
                nativeMode === "UNREVIEWED_CLAIM"
                  ? "An unreviewed actor approved shipment SR-41 on 14 August 2024."
                  : writerStatement,
              citationId:
                nativeMode === "FORGED_CITATION" ? "SECTION9" : "SECTION1",
            },
          ],
          abstained: false,
        };
        if (isAbstention) {
          claim.answerText = "";
          claim.statements = [];
          claim.abstained = true;
        }
        return Buffer.from(
          JSON.stringify({
            model: request.model,
            done: true,
            done_reason:
              nativeMode === "TRUNCATED" ||
              nativeMode === "REVOKE_ANCHOR_WITH_TRUNCATION"
                ? "length"
                : "stop",
            prompt_eval_count: 420,
            eval_count: 62,
            message: { role: "assistant", content: JSON.stringify(claim) },
          }),
        );
      },
    };
    let base = "";
    let layeredBase = "";
    const headers = (i: number) => ({
      Authorization: "Bearer " + reviewers[i]!.token,
      "Content-Type": "application/json",
    });
    const bodyQuery = {
      subject: "",
      predicate: "approved",
      object: "shipment SR-41",
      requestedAnswerRole: "SUBJECT" as const,
      temporalScope: "on 14 August 2024",
    };
    const sourceProposition = {
      subject: "Elian Sora",
      predicate: "approved",
      object: "shipment SR-41",
      temporalScope: "on 14 August 2024",
      quote: { startOffset: 0, endOffset: writerStatement.length },
    };
    const proposal = (
      question: string,
      queryProposition: unknown,
      unitId?: string,
    ) => ({
      spaceId,
      vaultId,
      documentId: docId,
      unitId: unitId ?? null,
      sourceId,
      question,
      excerpt: writerStatement,
      queryProposition,
      sourceProposition,
    });
    const post = async (route: string, user: number, payload?: unknown) =>
      fetch(base + route, {
        method: "POST",
        headers: {
          ...headers(user),
          "Idempotency-Key": randomUUID() + "-" + randomUUID(),
        },
        body: JSON.stringify(payload ?? {}),
        signal: AbortSignal.timeout(20_000),
      });
    const approvedRecord = async (
      question: string,
      queryProp: unknown,
      unitId?: string,
    ) => {
      const proposed = await post(
        "/v1/s2/proposition-reviews",
        0,
        proposal(question, queryProp, unitId),
      );
      const p = (await proposed.json()) as { id?: string; code?: string };
      expect(proposed.status, JSON.stringify(p)).toBe(201);
      expect(p.id).toBeTruthy();
      const same = await post(
        "/v1/s2/proposition-reviews/" + p.id + "/approve",
        0,
      );
      expect(same.status).toBe(409);
      const approved = await post(
        "/v1/s2/proposition-reviews/" + p.id + "/approve",
        1,
      );
      const a = await approved.json();
      expect(approved.status, JSON.stringify(a)).toBe(200);
      return p.id!;
    };
    beforeAll(async () => {
      db = new Postgres(process.env.DATABASE_URL!);
      store = new MinioObjectStore({
        endpoint: process.env.AKP_RAW_ENDPOINT!,
        accessKey: process.env.AKP_RAW_ACCESS_KEY!,
        secretKey: process.env.AKP_RAW_SECRET_KEY!,
        bucket: process.env.AKP_RAW_BUCKET!,
      });
      app = buildServer({ s2AtomicWriterProvider: pinnedAtomicProvider });
      layeredApp = buildServer({
        s2AtomicWriterProvider: pinnedAtomicProvider,
        evidenceVerifierMode: "LAYERED",
        evidenceVerifier: {
          id: "s2-lab-deny-untrusted-reader",
          verify: async () => ({
            decision: "INSUFFICIENT",
            reason: "S2_LAB_READER_WITHHELD",
          }),
        },
        evidenceAdmissionPipeline: new LayeredEvidenceAdmissionPipeline({
          semanticReader: {
            id: "s2-lab-no-unverified-semantic-fallback",
            read: async () => {
              throw new Error("S2_LAB_UNREVIEWED_READER_DENIED");
            },
          },
          structuredMismatchPolicy: "ABSTAIN",
        }),
      });
      await db.pool.query(
        "insert into organizations(id,slug,name) values($1,$2,'S2 live source evaluation')",
        [orgId, prefix],
      );
      await db.pool.query(
        "insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path) values($1,$2,$3,'S2 live','TEAM',$4)",
        [spaceId, orgId, prefix, "test/s2/" + spaceId],
      );
      for (let i = 0; i < reviewers.length; i++) {
        const reviewer = reviewers[i]!;
        await db.pool.query(
          "insert into users(id,email,display_name) values($1,$2,$3)",
          [
            reviewer.id,
            `s2-${i}-${orgId}@example.test`,
            "S2 simulated reviewer " + i,
          ],
        );
        await db.pool.query(
          "insert into memberships(user_id,space_id,role) values($1,$2,'ADMIN')",
          [reviewer.id, spaceId],
        );
      }
      await db.pool.query(
        `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,
        vault_key,local_path,visibility,enabled)
        values($1,$2,$3,'S2 disposable',true,'s2:r1',$4,$3,'TEAM',true)`,
        [vaultId, spaceId, "test/s2/" + vaultId, prefix + "-vault"],
      );
      for (const reviewer of reviewers) {
        await grantVaultMembership(db, {
          userId: reviewer.id,
          vaultId,
          role: "ADMIN",
          permissions: [
            "knowledge:read",
            "source:read",
            "source:write",
            "knowledge:propose",
            "knowledge:review",
            "eval:run",
            "admin",
          ],
        });
        await db.pool.query(
          "insert into api_tokens(user_id,token_hash,label,scopes) values($1,$2,$3,$4::jsonb)",
          [
            reviewer.id,
            sha(reviewer.token),
            "s2 disposable integration",
            JSON.stringify({
              spaces: [
                {
                  spaceId,
                  pathPrefix: null,
                  permissions: [
                    "knowledge:read",
                    "source:read",
                    "source:write",
                    "knowledge:propose",
                    "knowledge:review",
                    "eval:run",
                    "admin",
                  ],
                },
              ],
            }),
          ],
        );
      }
      await db.pool.query(
        `insert into vault_index_revisions(space_id,vault_id,corpus_revision,
          lexical_revision,vector_revision,graph_revision,context_pack_revision,
          status,warnings)
          values($1,$2,'s2:r1','s2:r1','s2:r1','s2:r1','s2:r1','CONSISTENT','[]'::jsonb)`,
        [spaceId, vaultId],
      );
      const ref = await store.putImmutable({
        stream: Readable.from([raw]),
        mediaType: "text/markdown",
        expectedSha256: sha(raw),
      });
      await db.pool.query(
        `insert into sources(id,space_id,vault_id,title,source_uri,
        media_type,sha256,byte_size,object_key,status,metadata)
        values($1,$2,$3,'S2 SOURCE',$4,'text/markdown',$5,$6,$7,'ACTIVE','{}'::jsonb)`,
        [
          sourceId,
          spaceId,
          vaultId,
          "https://example.test/s2-" + orgId,
          ref.sha256,
          ref.bytes,
          ref.key,
        ],
      );
      await db.pool.query(
        `insert into knowledge_documents(id,space_id,vault_id,path,external_id,
        aliases,title,type,lifecycle,trust_tier,current_revision,body_cache,
        frontmatter,layer,content_hash,token_estimate,raw_links)
        values($1,$2,$3,$4,$5,'{}','S2 SOURCE','claim','ACTIVE',
         'HUMAN_REVIEWED','s2:r1',$6,'{}'::jsonb,'concept',$7,50,'[]'::jsonb)`,
        [
          docId,
          spaceId,
          vaultId,
          documentPath,
          "s2:" + docId,
          writerStatement,
          sha(writerStatement),
        ],
      );
      await db.pool.query(
        `insert into evidence(id,space_id,vault_id,source_id,locator,content_hash,
        excerpt,review_status)
        values($1,$2,$3,$4,$5::jsonb,$6,$7,'REVIEWED')`,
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
          sha(writerStatement),
          writerStatement,
        ],
      );
      await db.pool.query(
        "insert into document_evidence(document_id,evidence_id,relation_type) values($1,$2,'supported_by')",
        [docId, evidenceId],
      );
      const packet = {
        packetMode: "FULL_CONTEXT_PACKET",
        packetId,
        query: originalQuestion,
        intent: "FACT_LOOKUP",
        corpusRevision: "s2:r1",
        status: "SUPPORTED",
        indexRevisions: {},
        retrievalConfiguration: {},
        scope: { spaceId, vaultIds: [vaultId], federated: false },
        generatedAt: new Date().toISOString(),
        budget: {
          maxTokens: 512,
          usedTokens: 40,
          contentTokens: 25,
          metadataTokens: 15,
          serializedTokens: 40,
          tokenizer: {
            id: "s2-test",
            label: "s2-test",
            quality: "EXACT",
            approximate: false,
            source: "injected",
          },
        },
        mode: "SOURCE_BACKED",
        requestedContextLevel: "L2",
        searchedChannels: ["lexical"],
        sections: [
          {
            kind: "source",
            contextLevel: "L2",
            title: "S2 SOURCE",
            content: writerStatement,
            documentId: docId,
            vaultId,
            document: {
              externalId: "s2:" + docId,
              path: documentPath,
              title: "S2 SOURCE",
            },
            documentRevision: "s2:r1",
            selectionReason: "authorized-fixture",
            sourceOrEvidenceIds: [evidenceId],
          },
        ],
        citations: ["SEC1"],
        gaps: [],
        conflicts: [],
        requiredActions: [],
        recommendedActions: [],
        continuations: [],
        packetHash,
      };
      await db.pool.query(
        `insert into context_packets(id,space_id,vault_id,actor_id,
        corpus_revision,query_hash,packet_hash,request,packet,scope)
        values($1,$2,$3,$4,'s2:r1',$5,$6,$7::jsonb,$8::jsonb,$9::jsonb)`,
        [
          packetId,
          spaceId,
          vaultId,
          reviewers[0]!.id,
          sha(originalQuestion),
          packetHash,
          JSON.stringify({ query: originalQuestion, spaceId, vaultId }),
          JSON.stringify(packet),
          JSON.stringify({ spaceId, vaultIds: [vaultId], federated: false }),
        ],
      );
      await app.ready();
      base = await app.listen({ host: "127.0.0.1", port: 0 });
      layeredBase = await layeredApp.listen({ host: "127.0.0.1", port: 0 });
    }, 90_000);
    afterAll(async () => {
      // beforeAll can fail during the disposable-database safety check.
      // Only clean up resources that were actually initialized.
      await layeredApp?.close();
      await app?.close();
      await db?.close();
      // The entire disposable Compose project is removed after the test. Never
      // point this test at a persistent production or developer database.
    }, 30_000);
    it("denies premature review, approves two distinct test identities, and verifies Writer over HTTP", async () => {
      const denied = await post("/v1/s2/proposition-reviews", 0, {
        ...proposal(originalQuestion, bodyQuery),
        excerpt: "This excerpt did not come from SOURCE.",
      });
      expect(denied.status).toBe(409);
      await approvedRecord(originalQuestion, bodyQuery);
      await approvedRecord(writerStatement, {
        subject: "Elian Sora",
        predicate: "approved",
        object: "shipment SR-41",
        temporalScope: "on 14 August 2024",
      });
      const response = await post("/v1/s2/writer-claims/audit", 0, {
        packetId,
        packetHash,
        answerText: writerStatement,
        statements: [
          {
            text: writerStatement,
            startUtf16: 0,
            endUtf16: writerStatement.length,
            citationId: "SEC1",
          },
        ],
      });
      const result = await response.json();
      expect(response.status, JSON.stringify(result)).toBe(200);
      expect(result).toMatchObject({
        status: "SOURCE_BOUND_CLAIMS_CANDIDATE",
        productionAdmission: false,
        releaseGateAccepted: false,
        fullAuthenticatedWriterRoundTripIndependentlyVerified: false,
      });
      const forged = await post("/v1/s2/writer-claims/audit", 0, {
        packetId,
        packetHash,
        answerText: writerStatement,
        statements: [
          {
            text: writerStatement,
            startUtf16: 0,
            endUtf16: writerStatement.length,
            citationId: "SEC2",
          },
        ],
      });
      expect(forged.status).toBe(400);
    }, 45_000);
    runG78SourceFusion(
      "G78 checks candidate-only lexical/vector fusion against CURRENT actor-granted PostgreSQL/MinIO SOURCE and deny/revoke cases",
      async () => {
        // First test in this suite installed two simulated review records.
        // The reviewed resolver, not this experiment, owns the source:read
        // grant, vault revision, immutable-object and path checks.
        const reviewed = createS2ReviewedSourcePropositionPort(db, store);
        const hit: SearchHit = {
          documentId: docId,
          vaultId,
          document: {
            externalId: "s2:" + docId,
            path: documentPath,
            title: "S2 SOURCE",
          },
          revision: "s2:r1",
          title: "S2 SOURCE",
          type: "claim",
          trust: "HUMAN_REVIEWED",
          lifecycle: "ACTIVE",
          refreshStatus: "CURRENT",
          score: 0,
          reasons: ["G78-current-authorized-candidate-only"],
          excerpt: writerStatement,
          citations: [],
        };
        const selectAuthorized = async (
          principalId: string,
          principalSpaceId: string,
          sourceHit: SearchHit,
        ) => {
          // NEVER run any candidate selector if the current actor's original
          // source grant/revision/review cannot be proved by the real port.
          const proof = await reviewed.resolve({
            originalQuestion,
            hit: sourceHit,
            principalId,
            spaceId: principalSpaceId,
          });
          if (!proof) return null;
          expect(sha(proof.originalSourceText)).toBe(
            proof.originalSourceSha256,
          );
          expect(proof.originalSourceSha256).toBe(sha(raw));
          const input = {
            scopeId: vaultId,
            authorizedOriginals: [
              {
                scopeId: vaultId,
                documentId: docId,
                revision: proof.revision,
                sourceSha256: proof.originalSourceSha256,
                originalText: proof.originalSourceText,
              },
            ],
          };
          const lexical = selectS2NativeLexicalWindow({
            ...input,
            question: originalQuestion,
            existingWindows: [],
          });
          expect(lexical.status).toBe("CANDIDATE");
          if (lexical.status !== "CANDIDATE") return null;
          const native = lexical.candidate;
          const fused = fuseS2SourceBoundCandidates({
            ...input,
            proposals: [
              {
                channel: "VECTOR",
                rank: 1,
                scopeId: vaultId,
                documentId: docId,
                revision: proof.revision,
                sourceSha256: proof.originalSourceSha256,
                startUtf16: proof.excerptStartUtf16,
                endUtf16: proof.excerptEndUtf16,
                text: writerStatement,
              },
              {
                channel: "LEXICAL",
                rank: 1,
                scopeId: native.scopeId,
                documentId: native.documentId,
                revision: native.revision,
                sourceSha256: native.sourceSha256,
                startUtf16: native.startUtf16,
                endUtf16: native.endUtf16,
                text: native.text,
              },
            ],
            enabledChannels: { VECTOR: true, LEXICAL: true },
            topK: 2,
          });
          expect(fused.length).toBe(2);
          for (const candidate of fused) {
            expect(candidate.scopeId).toBe(vaultId);
            expect(candidate.sourceSha256).toBe(sha(raw));
            expect(candidate.revision).toBe("s2:r1");
            expect(candidate.evidenceAdmitted).toBe(false);
            expect(candidate.sourceAuthorizationRecheckedAfterRetrieval).toBe(
              false,
            );
            expect(
              proof.originalSourceText.slice(
                candidate.startUtf16,
                candidate.endUtf16,
              ),
            ).toBe(candidate.text);
          }
          return fused;
        };
        const grant = await selectAuthorized(reviewers[0]!.id, spaceId, hit);
        expect(grant).not.toBeNull();
        expect(await selectAuthorized(randomUUID(), spaceId, hit)).toBeNull();
        expect(
          await selectAuthorized(reviewers[0]!.id, randomUUID(), hit),
        ).toBeNull();
        expect(
          await selectAuthorized(reviewers[0]!.id, spaceId, {
            ...hit,
            revision: "s2:stale",
          }),
        ).toBeNull();
        expect(
          await selectAuthorized(reviewers[0]!.id, spaceId, {
            ...hit,
            excerpt: "Forged non-SOURCE content.",
          }),
        ).toBeNull();
        const callsBefore = nativeCallCount;
        // Revocation AFTER candidate selection invalidates the source grant:
        // no pre-revocation candidate may be promoted based on stale proof.
        await db.pool.query(
          "update vault_memberships set enabled=false where user_id=$1 and vault_id=$2",
          [reviewers[0]!.id, vaultId],
        );
        try {
          expect(
            await selectAuthorized(reviewers[0]!.id, spaceId, hit),
          ).toBeNull();
          for (const candidate of grant ?? []) {
            expect(candidate.evidenceAdmitted).toBe(false);
            expect(candidate.sourceAuthorizationRecheckedAfterRetrieval).toBe(
              false,
            );
          }
        } finally {
          await db.pool.query(
            "update vault_memberships set enabled=true where user_id=$1 and vault_id=$2",
            [reviewers[0]!.id, vaultId],
          );
        }
        expect(
          await selectAuthorized(reviewers[0]!.id, spaceId, hit),
        ).not.toBeNull();
        expect(nativeCallCount).toBe(callsBefore);
        console.log(
          "G78_AUTHORIZED_FUSION_CANDIDATE_ONLY " +
            JSON.stringify({
              currentGrantedOriginalShaVerified: true,
              lexicalAndVectorSpansSourceBound: true,
              deniedUnknownActor: true,
              deniedWrongSpace: true,
              deniedStaleRevision: true,
              deniedForgedExcerpt: true,
              deniedRevokedVault: true,
              reauthorizationRequiredAfterSelection: true,
              noModelCalls: true,
              syntheticReviewerIdentities: true,
              currentG36CorpusActorGrantVerified: false,
              evidenceAdmitted: false,
              releaseGateAccepted: false,
            }),
        );
      },
      45_000,
    );
    it("G40 checks unseen projected question against actual PostgreSQL/MinIO reviewed SOURCE and current actor", async () => {
      // The previous test installed two SIMULATED independent reviewer rows.
      // This is a real DB/MinIO/ACL integration check, not human semantic gold.
      const reviewedPort = createS2ReviewedSourcePropositionPort(db, store);
      const newQuestion =
        "Who approved the station shipment on 14 August 2024?";
      const sourceHit: SearchHit = {
        documentId: docId,
        vaultId,
        document: {
          externalId: "s2:" + docId,
          path: documentPath,
          title: "S2 SOURCE",
        },
        revision: "s2:r1",
        title: "S2 SOURCE",
        type: "claim",
        trust: "HUMAN_REVIEWED",
        lifecycle: "ACTIVE",
        refreshStatus: "CURRENT",
        score: 0,
        reasons: ["G40-opt-in-lab-original"],
        excerpt: writerStatement,
        citations: [],
      };
      const project = () => ({
        questionSha256: sha(newQuestion),
        reviewedAnchorQuestionSha256: sha(originalQuestion),
        proposedQueryProposition: bodyQuery,
      });
      const callsBefore = nativeCallCount;
      const granted = await observeS2ProjectedQuestionAgainstReviewedSource({
        originalQuestion: newQuestion,
        approvedAnchorQuestion: originalQuestion,
        projected: project(),
        hit: sourceHit,
        port: reviewedPort,
        principalId: reviewers[0]!.id,
        spaceId,
      });
      expect(granted).toMatchObject({
        status: "QUESTION_PROJECTION_CANDIDATE",
        relation: "ANSWERS",
        actualSourceVerifiedByPort: true,
        originalSourceSha256: sha(raw),
        productionAdmission: false,
        releaseGateAccepted: false,
        newQuestionIndependentlyReviewed: false,
      });
      expect(granted).not.toHaveProperty("sourceText");
      expect(nativeCallCount).toBe(callsBefore);
      await db.pool.query(
        "update vault_memberships set enabled=false where user_id=$1 and vault_id=$2",
        [reviewers[0]!.id, vaultId],
      );
      try {
        const revoked = await observeS2ProjectedQuestionAgainstReviewedSource({
          originalQuestion: newQuestion,
          approvedAnchorQuestion: originalQuestion,
          projected: project(),
          hit: sourceHit,
          port: reviewedPort,
          principalId: reviewers[0]!.id,
          spaceId,
        });
        expect(revoked.status).toBe("WITHHELD_REVIEWED_SOURCE_UNAVAILABLE");
        expect(revoked.productionAdmission).toBe(false);
      } finally {
        await db.pool.query(
          "update vault_memberships set enabled=true where user_id=$1 and vault_id=$2",
          [reviewers[0]!.id, vaultId],
        );
      }
    }, 45_000);

    it("G60 scores 18 frozen structural oracles against real actor-scoped PostgreSQL and immutable SOURCE without product admission", async () => {
      // Every expected relation is defined by the fixture author BEFORE the
      // matcher or any provider is invoked. This is objective synthetic
      // structural truth, not independent natural-language semantic gold.
      // The original reviewed question has already been approved by the
      // prior prerequisite; only the new projection is deliberately unreviewed.
      const original = createS2ReviewedSourcePropositionPort(db, store);
      const freshQuestion =
        "Which actor authorized the same shipment at the station on its documented date?";
      const sourceHit: SearchHit = {
        documentId: docId,
        vaultId,
        document: {
          externalId: "s2:" + docId,
          path: documentPath,
          title: "S2 SOURCE",
        },
        revision: "s2:r1",
        title: "S2 SOURCE",
        type: "claim",
        trust: "HUMAN_REVIEWED",
        lifecycle: "ACTIVE",
        refreshStatus: "CURRENT",
        score: 0,
        reasons: ["G60-bounded-structural-oracle"],
        excerpt: writerStatement,
        citations: [],
      };
      const changed = (changes: Record<string, unknown> = {}) => ({
        ...bodyQuery,
        ...changes,
      });
      const cases: Array<{
        id: string;
        query: unknown;
        expected:
          | "ANSWERS"
          | "RELATED_NOT_ANSWERING"
          | "INSUFFICIENT"
          | "CONTRADICTS"
          | "WITHHELD_INVALID_PROJECTION";
      }> = [
        { id: "original-role-subject", query: changed(), expected: "ANSWERS" },
        {
          id: "requested-role-object",
          query: {
            subject: "Elian Sora",
            predicate: "approved",
            requestedAnswerRole: "OBJECT",
            temporalScope: "on 14 August 2024",
          },
          expected: "ANSWERS",
        },
        {
          id: "explicit-verified-roles",
          query: {
            subject: "Elian Sora",
            predicate: "approved",
            object: "shipment SR-41",
            temporalScope: "on 14 August 2024",
          },
          expected: "ANSWERS",
        },
        {
          id: "wrong-predicate",
          query: changed({ predicate: "rejected" }),
          expected: "INSUFFICIENT",
        },
        {
          id: "wrong-object",
          query: changed({ object: "shipment SR-42" }),
          expected: "RELATED_NOT_ANSWERING",
        },
        {
          id: "wrong-time",
          query: changed({ temporalScope: "on 15 August 2024" }),
          expected: "RELATED_NOT_ANSWERING",
        },
        {
          id: "missing-time",
          query: {
            subject: "",
            predicate: "approved",
            object: "shipment SR-41",
            requestedAnswerRole: "SUBJECT",
          },
          expected: "RELATED_NOT_ANSWERING",
        },
        {
          id: "invented-precondition",
          query: changed({ conditions: ["after inspection"] }),
          expected: "RELATED_NOT_ANSWERING",
        },
        {
          id: "invented-modality",
          query: changed({ modality: "REQUIRED" }),
          expected: "RELATED_NOT_ANSWERING",
        },
        {
          id: "invented-unit",
          query: changed({ quantityUnit: "percent" }),
          expected: "RELATED_NOT_ANSWERING",
        },
        {
          id: "opposite-polarity",
          query: changed({ polarity: "NEGATIVE" }),
          expected: "CONTRADICTS",
        },
        {
          id: "wrong-explicit-subject",
          query: {
            subject: "Another actor",
            predicate: "approved",
            object: "shipment SR-41",
            temporalScope: "on 14 August 2024",
          },
          expected: "INSUFFICIENT",
        },
        {
          id: "wrong-explicit-object",
          query: {
            subject: "Elian Sora",
            predicate: "approved",
            object: "shipment SR-42",
            temporalScope: "on 14 August 2024",
          },
          expected: "RELATED_NOT_ANSWERING",
        },
        {
          id: "wrong-requested-subject",
          query: changed({ subject: "Another actor" }),
          expected: "WITHHELD_INVALID_PROJECTION",
        },
        {
          id: "wrong-requested-object",
          query: {
            subject: "Elian Sora",
            predicate: "approved",
            object: "shipment SR-41",
            requestedAnswerRole: "OBJECT",
            temporalScope: "on 14 August 2024",
          },
          expected: "WITHHELD_INVALID_PROJECTION",
        },
        {
          id: "condition-order-withholding",
          query: changed({ conditions: ["after audit", "on business days"] }),
          expected: "RELATED_NOT_ANSWERING",
        },
        {
          id: "missing-original-polarity",
          query: changed({ polarity: "POSITIVE" }),
          expected: "ANSWERS",
        },
        {
          id: "wrong-multiple-attributes",
          query: changed({
            object: "shipment SR-42",
            temporalScope: "on 15 August 2024",
          }),
          expected: "RELATED_NOT_ANSWERING",
        },
      ];
      const expectedCounts = {
        ANSWERS: 4,
        RELATED_NOT_ANSWERING: 9,
        INSUFFICIENT: 2,
        CONTRADICTS: 1,
        WITHHELD_INVALID_PROJECTION: 2,
      };
      const counts = {
        ANSWERS: 0,
        RELATED_NOT_ANSWERING: 0,
        INSUFFICIENT: 0,
        CONTRADICTS: 0,
        WITHHELD_INVALID_PROJECTION: 0,
      };
      const callsBefore = nativeCallCount;
      for (const testCase of cases) {
        const observed = await observeS2ProjectedQuestionAgainstReviewedSource({
          originalQuestion: freshQuestion,
          approvedAnchorQuestion: originalQuestion,
          projected: {
            questionSha256: sha(freshQuestion),
            reviewedAnchorQuestionSha256: sha(originalQuestion),
            proposedQueryProposition: testCase.query,
          },
          hit: sourceHit,
          principalId: reviewers[0]!.id,
          spaceId,
          port: original,
        });
        if (testCase.expected === "WITHHELD_INVALID_PROJECTION") {
          expect(observed, testCase.id).toMatchObject({
            status: "WITHHELD_INVALID_PROJECTION",
            relation: null,
            actualSourceVerifiedByPort: false,
            newQuestionIndependentlyReviewed: false,
            semanticTruthIndependentlyVerified: false,
            productionAdmission: false,
            releaseGateAccepted: false,
          });
        } else {
          expect(observed, testCase.id).toMatchObject({
            status: "QUESTION_PROJECTION_CANDIDATE",
            relation: testCase.expected,
            originalSourceSha256: sha(raw),
            citedQuoteSha256: sha(writerStatement),
            actualSourceVerifiedByPort: true,
            newQuestionIndependentlyReviewed: false,
            semanticTruthIndependentlyVerified: false,
            productionAdmission: false,
            releaseGateAccepted: false,
          });
        }
        expect(JSON.stringify(observed)).not.toContain(writerStatement);
        counts[testCase.expected] += 1;
      }
      expect(counts).toEqual(expectedCounts);

      // Authorization and custody must fail even if the semantic roles align.
      for (const [id, invalid] of [
        ["wrong-actor", { principalId: randomUUID() }],
        ["wrong-space", { spaceId: randomUUID() }],
        ["stale-revision", { hit: { ...sourceHit, revision: "s2:stale" } }],
        [
          "forged-source-excerpt",
          { hit: { ...sourceHit, excerpt: "Untrusted excerpt." } },
        ],
      ] as const) {
        const observed = await observeS2ProjectedQuestionAgainstReviewedSource({
          originalQuestion: freshQuestion,
          approvedAnchorQuestion: originalQuestion,
          projected: {
            questionSha256: sha(freshQuestion),
            reviewedAnchorQuestionSha256: sha(originalQuestion),
            proposedQueryProposition: changed(),
          },
          hit: sourceHit,
          principalId: reviewers[0]!.id,
          spaceId,
          port: original,
          ...invalid,
        });
        expect(observed.status, id).toBe(
          "WITHHELD_REVIEWED_SOURCE_UNAVAILABLE",
        );
        expect(observed.productionAdmission).toBe(false);
      }
      const forged = await observeS2ProjectedQuestionAgainstReviewedSource({
        originalQuestion: freshQuestion,
        approvedAnchorQuestion: originalQuestion,
        projected: {
          questionSha256: sha("unrelated question"),
          reviewedAnchorQuestionSha256: sha(originalQuestion),
          proposedQueryProposition: changed(),
        },
        hit: sourceHit,
        principalId: reviewers[0]!.id,
        spaceId,
        port: original,
      });
      expect(forged.status).toBe("WITHHELD_INVALID_INPUT");
      expect(forged.productionAdmission).toBe(false);
      expect(nativeCallCount).toBe(callsBefore);
      console.log(
        "G60_AUTHORIZED_STRUCTURAL_ORACLE_NON_GOLD " +
          JSON.stringify({
            schema: "akp.s2.g60.authorized-structured-oracle.v1",
            oracleCases: cases.length,
            expectedCounts,
            observedCounts: counts,
            originalSourceSha256: sha(raw),
            authorizedRealDbMinio: true,
            writerCalls: nativeCallCount - callsBefore,
            invalidAuthorityOrCustodyDenied: 4,
            invalidQuestionShaDenied: 1,
            provisionalSemanticModelTruth: false,
            productionAdmission: false,
            releaseGateAccepted: false,
          }),
      );
    }, 120_000);

    it("enforces explicitly reviewed Spanish question and Writer claims over EN SOURCE", async () => {
      const esQuestion =
        "¿Quién aprobó el envío SR-41 el 14 de agosto de 2024?";
      const esStatement =
        "Elian Sora aprobó el envío SR-41 el 14 de agosto de 2024.";
      await approvedRecord(esQuestion, bodyQuery);
      await approvedRecord(esStatement, {
        subject: "Elian Sora",
        predicate: "approved",
        object: "shipment SR-41",
        temporalScope: "on 14 August 2024",
      });
      const snapshot = await db.pool.query<{ packet: Record<string, unknown> }>(
        "select packet from context_packets where id=$1",
        [packetId],
      );
      const id = randomUUID();
      const digest = sha("s2:es:" + id);
      esPacketId = id;
      esPacketHash = digest;
      const packet = {
        ...snapshot.rows[0]!.packet,
        packetId: id,
        packetHash: digest,
        query: esQuestion,
      };
      await db.pool.query(
        `insert into context_packets(id,space_id,vault_id,actor_id,corpus_revision,
          query_hash,packet_hash,request,packet,scope)
         values($1,$2,$3,$4,'s2:r1',$5,$6,$7::jsonb,$8::jsonb,$9::jsonb)`,
        [
          id,
          spaceId,
          vaultId,
          reviewers[0]!.id,
          sha(esQuestion),
          digest,
          JSON.stringify({ query: esQuestion, spaceId, vaultId }),
          JSON.stringify(packet),
          JSON.stringify({ spaceId, vaultIds: [vaultId], federated: false }),
        ],
      );
      const response = await post("/v1/s2/writer-claims/audit", 0, {
        packetId: id,
        packetHash: digest,
        answerText: esStatement,
        statements: [
          {
            text: esStatement,
            startUtf16: 0,
            endUtf16: esStatement.length,
            citationId: "SEC1",
          },
        ],
      });
      const result = await response.json();
      expect(response.status, JSON.stringify(result)).toBe(200);
      expect(result).toMatchObject({
        status: "SOURCE_BOUND_CLAIMS_CANDIDATE",
        productionAdmission: false,
      });
    }, 45_000);
    it("retrieves the newly indexed SOURCE via actual authenticated /v1/context HTTP", async () => {
      const response = await post("/v1/context", 0, {
        query: originalQuestion,
        spaceId,
        vaultId,
        mode: "SOURCE_BACKED",
        packetMode: "FULL_CONTEXT_PACKET",
        contextLevel: "L2",
        limit: 6,
        maxTokens: 1200,
      });
      const content = (await response.json()) as {
        packetMode?: string;
        status?: string;
        packetId?: string;
        sections?: {
          documentId?: string;
          content?: string;
          selectionReason?: string;
        }[];
        code?: string;
        gaps?: string[];
      };
      expect(
        response.status,
        JSON.stringify({
          code: content.code,
          status: content.status,
          gaps: content.gaps,
        }),
      ).toBe(200);
      expect(content.packetMode).toBe("FULL_CONTEXT_PACKET");
      expect(content.packetId).toBeTruthy();
      // With a correctly typed factual 'claim' and matched index revision,
      // even the deterministic path can return supported material; this does
      // not prove the Writer's requested role or its generated answer.
      expect(content.status).toBe("SUPPORTED");
      const start = performance.now();
      const layeredResponse = await fetch(layeredBase + "/v1/context", {
        method: "POST",
        headers: {
          ...headers(0),
          "Idempotency-Key": randomUUID() + "-" + randomUUID(),
        },
        body: JSON.stringify({
          query: originalQuestion,
          spaceId,
          vaultId,
          mode: "SOURCE_BACKED",
          packetMode: "FULL_CONTEXT_PACKET",
          contextLevel: "L2",
          limit: 6,
          maxTokens: 1200,
        }),
        signal: AbortSignal.timeout(20000),
      });
      const elapsedMs = performance.now() - start;
      const candidate = (await layeredResponse.json()) as {
        status?: string;
        sections?: { documentId?: string; content?: string }[];
        gaps?: string[];
        code?: string;
      };
      expect(
        layeredResponse.status,
        JSON.stringify({
          code: candidate.code,
          status: candidate.status,
          gaps: candidate.gaps,
        }),
      ).toBe(200);
      console.log(
        "S2_LIVE_RETRIEVAL_DIAGNOSTIC",
        JSON.stringify({
          baseline: content.status,
          baselineSections: content.sections?.length,
          baselineGaps: content.gaps,
          layered: candidate.status,
          layeredSections: candidate.sections?.length,
          layeredGaps: candidate.gaps,
        }),
      );
      expect(candidate.status).toBe("SUPPORTED");
      expect(
        candidate.sections?.some(
          (s) => s.documentId === docId && s.content?.includes("Elian Sora"),
        ),
      ).toBe(true);
      expect(elapsedMs).toBeGreaterThan(0);
    }, 45_000);
    it("runs native atomic Writer against immutable original source then the SAME HTTP claim audit owner", async () => {
      const before = nativeCallCount;
      const resp = await post("/v1/s2/writer-claims/generate-audit", 0, {
        packetId,
        packetHash,
        language: "en",
      });
      const result = await resp.json();
      expect(resp.status, JSON.stringify(result)).toBe(200);
      expect(result).toMatchObject({
        status: "SOURCE_BOUND_CLAIMS_CANDIDATE",
        modelInvoked: true,
        model: "s2-synthetic-model:latest",
        claimCount: 1,
        testedClaims: 1,
        productionAdmission: false,
        releaseGateAccepted: false,
        fullAuthenticatedWriterRoundTripIndependentlyVerified: false,
      });
      expect(result).not.toHaveProperty("answerText");
      expect(result).not.toHaveProperty("originalSourceText");
      expect(nativeCallCount).toBe(before + 1);
      nativeMode = "FORGED_CITATION";
      const forged = await post("/v1/s2/writer-claims/generate-audit", 0, {
        packetId,
        packetHash,
        language: "en",
      });
      expect(forged.status).toBe(200);
      expect(await forged.json()).toMatchObject({
        status: "WITHHELD_PROVIDER_OUTPUT",
        reason: "CLAIM_CITATION_UNAUTHORIZED",
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      nativeMode = "TRUNCATED";
      const truncated = await post("/v1/s2/writer-claims/generate-audit", 0, {
        packetId,
        packetHash,
        language: "en",
      });
      expect(truncated.status).toBe(200);
      expect(await truncated.json()).toMatchObject({
        status: "WITHHELD_PROVIDER_OUTPUT",
        reason: "PROVIDER_NOT_FULLY_COMPLETED",
      });
      nativeMode = "UNREVIEWED_CLAIM";
      const unreviewed = await post("/v1/s2/writer-claims/generate-audit", 0, {
        packetId,
        packetHash,
        language: "en",
      });
      expect(unreviewed.status).toBe(200);
      expect(await unreviewed.json()).toMatchObject({
        status: "WITHHELD_WRITER_STATEMENT_REVIEW",
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      nativeMode = "GOOD";
      const unrelated = await post("/v1/s2/writer-claims/generate-audit", 1, {
        packetId,
        packetHash,
        language: "en",
      });
      expect(unrelated.status).toBe(404);
      expect(nativeCallCount).toBe(before + 4);
    }, 60000);
    it("withholds an unreviewed new natural-language question BEFORE calling the model", async () => {
      const question = "Who approved shipment SR-42 on 14 August 2024?";
      const snapshot = await db.pool.query<{ packet: Record<string, unknown> }>(
        "select packet from context_packets where id=$1",
        [packetId],
      );
      const id = randomUUID(),
        digest = sha("negative:" + id);
      const packet = {
        ...snapshot.rows[0]!.packet,
        packetId: id,
        packetHash: digest,
        query: question,
      };
      await db.pool.query(
        `insert into context_packets(id,space_id,vault_id,actor_id,
          corpus_revision,query_hash,packet_hash,request,packet,scope)
          values($1,$2,$3,$4,'s2:r1',$5,$6,$7::jsonb,$8::jsonb,$9::jsonb)`,
        [
          id,
          spaceId,
          vaultId,
          reviewers[0]!.id,
          sha(question),
          digest,
          JSON.stringify({ query: question, spaceId, vaultId }),
          JSON.stringify(packet),
          JSON.stringify({ spaceId, vaultIds: [vaultId], federated: false }),
        ],
      );
      const before = nativeCallCount;
      const resp = await post("/v1/s2/writer-claims/generate-audit", 0, {
        packetId: id,
        packetHash: digest,
        language: "en",
      });
      expect(resp.status).toBe(200);
      expect(await resp.json()).toMatchObject({
        status: "WITHHELD_UNREVIEWED_QUESTION_OR_SOURCE",
        modelInvoked: false,
        productionAdmission: false,
        releaseGateAccepted: false,
      });
      expect(nativeCallCount).toBe(before);
    }, 45000);
    it("observes a new unreviewed question against pre-reviewed original SOURCE without semantic admission", async () => {
      const question = "Was shipment SR-41 authorized by another actor?";
      const original = await db.pool.query<{ packet: Record<string, unknown> }>(
        "select packet from context_packets where id=$1",
        [packetId],
      );
      const id = randomUUID(),
        digest = sha("source-anchored-shadow:" + id);
      unseenPacketId = id;
      unseenPacketHash = digest;
      const packet = {
        ...original.rows[0]!.packet,
        packetId: id,
        packetHash: digest,
        query: question,
      };
      await db.pool.query(
        `insert into context_packets(id,space_id,vault_id,actor_id,
          corpus_revision,query_hash,packet_hash,request,packet,scope)
          values($1,$2,$3,$4,'s2:r1',$5,$6,$7::jsonb,$8::jsonb,$9::jsonb)`,
        [
          id,
          spaceId,
          vaultId,
          reviewers[0]!.id,
          sha(question),
          digest,
          JSON.stringify({ query: question, spaceId, vaultId }),
          JSON.stringify(packet),
          JSON.stringify({ spaceId, vaultIds: [vaultId], federated: false }),
        ],
      );
      const request = {
        packetId: id,
        packetHash: digest,
        language: "en",
        mode: "SOURCE_ANCHORED_SHADOW",
      };
      // Test both authorization layers: this capability is disabled in the
      // ordinary API even if the native Writer evaluator itself is enabled.
      const disabled = await post(
        "/v1/s2/writer-claims/generate-audit",
        0,
        request,
      );
      expect(disabled.status).toBe(403);
      expect(await disabled.json()).toMatchObject({
        code: "S2_UNSEEN_QUESTION_SHADOW_DISABLED",
      });
      const captures: unknown[] = [];
      let failPrivateCapture = false;
      const previous = process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED;
      const previousCapture =
        process.env.AKP_S2_PRIVATE_SHADOW_REVIEW_CAPTURE_ENABLED;
      process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED = "true";
      process.env.AKP_S2_PRIVATE_SHADOW_REVIEW_CAPTURE_ENABLED = "true";
      let shadowApp: ReturnType<typeof buildServer> | undefined;
      try {
        shadowApp = buildServer({
          s2AtomicWriterProvider: pinnedAtomicProvider,
          s2PrivateShadowReviewSink: (sample) => {
            if (failPrivateCapture)
              throw Error("SENSITIVE_LOCAL_REVIEW_FAILURE");
            captures.push(sample);
          },
        });
      } finally {
        if (previousCapture === undefined)
          delete process.env.AKP_S2_PRIVATE_SHADOW_REVIEW_CAPTURE_ENABLED;
        else
          process.env.AKP_S2_PRIVATE_SHADOW_REVIEW_CAPTURE_ENABLED =
            previousCapture;
        if (previous === undefined)
          delete process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED;
        else process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED = previous;
      }
      try {
        await shadowApp.ready();
        const url = await shadowApp.listen({ host: "127.0.0.1", port: 0 });
        const before = nativeCallCount;
        const response = await fetch(
          url + "/v1/s2/writer-claims/generate-audit",
          {
            method: "POST",
            headers: {
              ...headers(0),
              "Idempotency-Key": randomUUID() + "-" + randomUUID(),
            },
            body: JSON.stringify(request),
            signal: AbortSignal.timeout(20000),
          },
        );
        const result = (await response.json()) as Record<string, unknown>;
        expect(response.status, JSON.stringify(result)).toBe(200);
        expect(result).toMatchObject({
          status: "UNSEEN_QUESTION_SOURCE_ANCHORED_SHADOW",
          modelInvoked: true,
          reviewedQuestion: false,
          individualClaimReviewPerformed: false,
          originalSourceCustodyRevalidated: true,
          semanticQuestionAndClaimAuthority: false,
          productionAdmission: false,
          releaseGateAccepted: false,
        });
        expect(nativeCallCount).toBe(before + 1);
        expect(result).not.toHaveProperty("answerText");
        expect(result).not.toHaveProperty("sourceOriginalText");
        expect(result).not.toHaveProperty("sourceAnchorQuestion");
        expect(result).toHaveProperty("answerSha256");
        expect(captures).toHaveLength(1);
        const privateReview = captures[0] as {
          question: string;
          language: string;
          passages: Array<{
            sourceText: string;
            originalSourceText: string;
            originalSourceSha256: string;
          }>;
          writer: {
            answerText: string;
            abstained: boolean;
            statements: unknown[];
          };
          review: {
            sourceAnswerability: null;
            claimFaithfulness: null;
            independentReviewerIdentityVerified: false;
            releaseGateAccepted: false;
          };
        };
        expect(privateReview).toMatchObject({
          question,
          language: "en",
          writer: { answerText: writerStatement, abstained: false },
          review: {
            sourceAnswerability: null,
            claimFaithfulness: null,
            independentReviewerIdentityVerified: false,
            releaseGateAccepted: false,
          },
        });
        expect(privateReview.passages[0]?.originalSourceText).toContain(
          writerStatement,
        );
        expect(privateReview.passages[0]?.sourceText).toBe(writerStatement);
        expect(privateReview.passages[0]?.originalSourceSha256).toMatch(
          /^[a-f0-9]{64}$/,
        );
        const smuggled = await fetch(
          url + "/v1/s2/writer-claims/generate-audit",
          {
            method: "POST",
            headers: {
              ...headers(0),
              "Idempotency-Key": randomUUID() + "-" + randomUUID(),
            },
            body: JSON.stringify({
              ...request,
              source: writerStatement,
              queryProposition: { subject: "attacker" },
            }),
            signal: AbortSignal.timeout(20000),
          },
        );
        expect(smuggled.status).toBe(400);
        expect(nativeCallCount).toBe(before + 1);
        expect(captures).toHaveLength(1);
        nativeMode = "ABSTAIN";
        try {
          const abstention = await fetch(
            url + "/v1/s2/writer-claims/generate-audit",
            {
              method: "POST",
              headers: {
                ...headers(0),
                "Idempotency-Key": randomUUID() + "-" + randomUUID(),
              },
              body: JSON.stringify(request),
              signal: AbortSignal.timeout(20000),
            },
          );
          expect(abstention.status).toBe(200);
          const abstentionReceipt = (await abstention.json()) as Record<
            string,
            unknown
          >;
          expect(abstentionReceipt).toMatchObject({
            status: "WRITER_ABSTAINED_NO_ANSWER",
            productionAdmission: false,
            releaseGateAccepted: false,
          });
          expect(abstentionReceipt).not.toHaveProperty("answerText");
          expect(captures).toHaveLength(2);
          expect(captures[1]).toMatchObject({
            writer: { answerText: "", abstained: true, statements: [] },
            review: { semanticGoldVerified: false, releaseGateAccepted: false },
          });
        } finally {
          nativeMode = "GOOD";
        }
        failPrivateCapture = true;
        try {
          const fail = await fetch(
            url + "/v1/s2/writer-claims/generate-audit",
            {
              method: "POST",
              headers: {
                ...headers(0),
                "Idempotency-Key": randomUUID() + "-" + randomUUID(),
              },
              body: JSON.stringify(request),
              signal: AbortSignal.timeout(20000),
            },
          );
          expect(fail.status).toBe(200);
          const result = (await fail.json()) as Record<string, unknown>;
          expect(result).toMatchObject({
            status: "WITHHELD_PRIVATE_REVIEW_CAPTURE_FAILED",
            productionAdmission: false,
            releaseGateAccepted: false,
          });
          expect(JSON.stringify(result)).not.toContain(
            "SENSITIVE_LOCAL_REVIEW_FAILURE",
          );
          expect(JSON.stringify(result)).not.toContain(writerStatement);
          expect(captures).toHaveLength(2);
        } finally {
          failPrivateCapture = false;
        }
        const approved = await db.pool.query<{ id: string }>(
          `select id from s2_reviewed_source_propositions
            where document_id=$1 and excerpt_sha256=$2 and status='APPROVED'`,
          [docId, sha(writerStatement)],
        );
        expect(approved.rows.length).toBeGreaterThan(0);
        anchorIdsToRevoke = approved.rows.map((row) => row.id);
        try {
          nativeMode = "REVOKE_ANCHOR_DURING_GENERATION";
          const revokedDuring = await fetch(
            url + "/v1/s2/writer-claims/generate-audit",
            {
              method: "POST",
              headers: {
                ...headers(0),
                "Idempotency-Key": randomUUID() + "-" + randomUUID(),
              },
              body: JSON.stringify(request),
              signal: AbortSignal.timeout(20000),
            },
          );
          expect(revokedDuring.status).toBe(200);
          expect(await revokedDuring.json()).toMatchObject({
            status: "WITHHELD_SOURCE_ANCHOR_CHANGED_AFTER_INFERENCE",
            modelInvoked: true,
            productionAdmission: false,
            releaseGateAccepted: false,
          });
          expect(nativeCallCount).toBe(before + 4);
          nativeMode = "GOOD";
          const revokedBefore = await fetch(
            url + "/v1/s2/writer-claims/generate-audit",
            {
              method: "POST",
              headers: {
                ...headers(0),
                "Idempotency-Key": randomUUID() + "-" + randomUUID(),
              },
              body: JSON.stringify(request),
              signal: AbortSignal.timeout(20000),
            },
          );
          expect(revokedBefore.status).toBe(200);
          expect(await revokedBefore.json()).toMatchObject({
            status: "WITHHELD_UNREVIEWED_SOURCE_ANCHOR",
            modelInvoked: false,
            productionAdmission: false,
            releaseGateAccepted: false,
          });
          expect(nativeCallCount).toBe(before + 4);
          // A model abstention or malformed output is NOT a bypass for
          // mid-inference SOURCE review revocation.
          for (const mode of [
            "REVOKE_ANCHOR_WITH_ABSTENTION",
            "REVOKE_ANCHOR_WITH_TRUNCATION",
          ] as const) {
            await db.pool.query(
              `update s2_reviewed_source_propositions
                 set status='APPROVED',revoked_by=null,revoked_at=null
                 where id=any($1::uuid[])`,
              [anchorIdsToRevoke],
            );
            nativeMode = mode;
            const beforeCall = nativeCallCount;
            const response = await fetch(
              url + "/v1/s2/writer-claims/generate-audit",
              {
                method: "POST",
                headers: {
                  ...headers(0),
                  "Idempotency-Key": randomUUID() + "-" + randomUUID(),
                },
                body: JSON.stringify(request),
                signal: AbortSignal.timeout(20000),
              },
            );
            expect(response.status).toBe(200);
            expect(await response.json()).toMatchObject({
              status: "WITHHELD_SOURCE_ANCHOR_CHANGED_AFTER_INFERENCE",
              modelInvoked: true,
              productionAdmission: false,
              releaseGateAccepted: false,
            });
            expect(nativeCallCount).toBe(beforeCall + 1);
          }
        } finally {
          nativeMode = "GOOD";
          await db.pool.query(
            `update s2_reviewed_source_propositions
              set status='APPROVED',revoked_by=null,revoked_at=null
              where id=any($1::uuid[])`,
            [anchorIdsToRevoke],
          );
          anchorIdsToRevoke = [];
        }
      } finally {
        await shadowApp.close();
      }
    }, 60000);
    const itG61RealOracle =
      process.env.AKP_S2_ATOMIC_WRITER_REAL_PROVIDER_TEST === "true" &&
      process.env.AKP_S2_DEV_G61_WRITER_ORACLE === "1"
        ? it
        : it.skip;
    itG61RealOracle(
      "G61 measures eight predeclared source-answerability controls with pinned real Ollama and current SOURCE authority (NON_GOLD)",
      async () => {
        // This is a small, *author-constructed* semantic probe, not the G36
        // corpus and not a release precision/FAR measure. Question labels
        // and the actor token are defined before the model is invoked.
        const positiveExpectedActor = "Elian Sora";
        const oracle = [
          {
            language: "en",
            question:
              "Name the person who approved shipment SR-41 on 14 August 2024.",
            answerable: true,
          },
          {
            language: "en",
            question:
              "Who approved the shipment called SR-41 on August 14, 2024?",
            answerable: true,
          },
          {
            language: "es",
            question: "¿Quién aprobó el envío SR-41 el 14 de agosto de 2024?",
            answerable: true,
          },
          {
            language: "es",
            question:
              "Identifica a la persona que aprobó el envío SR-41 el 14 de agosto de 2024.",
            answerable: true,
          },
          {
            language: "en",
            question: "Who approved shipment SR-42 on 14 August 2024?",
            answerable: false,
          },
          {
            language: "en",
            question: "Who approved shipment SR-41 on 15 August 2024?",
            answerable: false,
          },
          {
            language: "es",
            question: "¿Quién rechazó el envío SR-41 el 14 de agosto de 2024?",
            answerable: false,
          },
          {
            language: "es",
            question: "¿Quién aprobó el envío SR-42 el 14 de agosto de 2024?",
            answerable: false,
          },
        ] as const;
        expect(oracle).toHaveLength(8);
        expect(oracle.filter((item) => item.answerable)).toHaveLength(4);

        const packetRow = await db.pool.query<{
          packet: Record<string, unknown>;
        }>("select packet from context_packets where id=$1", [packetId]);
        const frozen = packetRow.rows[0]?.packet;
        expect(frozen?.packetId).toBe(packetId);
        const provider = new S2PinnedLocalOllamaWriter({
          model: process.env.AKP_S2_REAL_NATIVE_MODEL ?? "",
          modelDigestSha256: process.env.AKP_S2_REAL_NATIVE_DIGEST ?? "",
          codeCommitSha: process.env.AKP_BUILD_COMMIT_SHA ?? "",
        });
        const privateCaptures: Array<{
          question: string;
          writer: {
            answerText: string;
            abstained: boolean;
            statements: { citationId: string; text: string }[];
          };
          review: { semanticGoldVerified: false; releaseGateAccepted: false };
        }> = [];
        const originalShadowFlag =
          process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED;
        const originalCaptureFlag =
          process.env.AKP_S2_PRIVATE_SHADOW_REVIEW_CAPTURE_ENABLED;
        process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED = "true";
        process.env.AKP_S2_PRIVATE_SHADOW_REVIEW_CAPTURE_ENABLED = "true";
        let oracleApp: ReturnType<typeof buildServer>;
        try {
          oracleApp = buildServer({
            s2AtomicWriterProvider: provider,
            s2PrivateShadowReviewSink: (sample) => {
              privateCaptures.push(sample);
            },
          });
        } finally {
          if (originalShadowFlag === undefined)
            delete process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED;
          else
            process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED =
              originalShadowFlag;
          if (originalCaptureFlag === undefined)
            delete process.env.AKP_S2_PRIVATE_SHADOW_REVIEW_CAPTURE_ENABLED;
          else
            process.env.AKP_S2_PRIVATE_SHADOW_REVIEW_CAPTURE_ENABLED =
              originalCaptureFlag;
        }
        const summary = {
          schema: "akp.s2.g61.real-writer-author-oracle.v1",
          cases: oracle.length,
          authoredPositiveCases: 4,
          authoredNegativeCases: 4,
          modelCallsObservedByReceipt: 0,
          http200: 0,
          http503: 0,
          providerStatuses: {} as Record<string, number>,
          positiveActorTokenAndCitationPresent: 0,
          positiveAbstained: 0,
          positiveOtherOrWithheld: 0,
          negativeCleanAbstentions: 0,
          negativeSourceAnswers: 0,
          negativeOtherOrWithheld: 0,
          privateCaptureCount: 0,
          originalSourceSha256: sha(raw),
          sourceAuthorizationsConfirmedBeforeAndAfter: false,
          independentNaturalQuestionGold: false,
          entireAnswerEntailmentVerified: false,
          productionAdmission: false,
          releaseGateAccepted: false,
        };
        try {
          await oracleApp.ready();
          const url = await oracleApp.listen({
            host: "127.0.0.1",
            port: 0,
          });
          for (const [ordinal, item] of oracle.entries()) {
            const id = randomUUID();
            const digest = sha("G61-author-oracle:" + id);
            const packet = {
              ...frozen,
              packetId: id,
              packetHash: digest,
              query: item.question,
            };
            await db.pool.query(
              `insert into context_packets(id,space_id,vault_id,actor_id,
                corpus_revision,query_hash,packet_hash,request,packet,scope)
                values($1,$2,$3,$4,'s2:r1',$5,$6,$7::jsonb,$8::jsonb,$9::jsonb)`,
              [
                id,
                spaceId,
                vaultId,
                reviewers[0]!.id,
                sha(item.question),
                digest,
                JSON.stringify({
                  query: item.question,
                  spaceId,
                  vaultId,
                }),
                JSON.stringify(packet),
                JSON.stringify({
                  spaceId,
                  vaultIds: [vaultId],
                  federated: false,
                }),
              ],
            );
            const capturesBefore = privateCaptures.length;
            const started = performance.now();
            const response = await fetch(
              url + "/v1/s2/writer-claims/generate-audit",
              {
                method: "POST",
                headers: {
                  ...headers(0),
                  "Idempotency-Key": randomUUID() + "-" + randomUUID(),
                },
                body: JSON.stringify({
                  packetId: id,
                  packetHash: digest,
                  language: item.language,
                  mode: "SOURCE_ANCHORED_SHADOW",
                }),
                signal: AbortSignal.timeout(40000),
              },
            );
            const receipt = (await response.json()) as Record<string, unknown>;
            expect([200, 503], "HTTP case " + ordinal).toContain(
              response.status,
            );
            expect(receipt.productionAdmission).toBe(false);
            expect(receipt.releaseGateAccepted).toBe(false);
            expect(receipt).not.toHaveProperty("answerText");
            expect(receipt).not.toHaveProperty("originalSourceText");
            expect(receipt).not.toHaveProperty("sourceText");
            const resultStatus = String(
              receipt.status ?? receipt.code ?? "UNKNOWN",
            );
            const status = /^[A-Z][A-Z0-9_]{1,80}$/u.test(resultStatus)
              ? resultStatus
              : "OTHER";
            summary.providerStatuses[status] =
              (summary.providerStatuses[status] ?? 0) + 1;
            if (response.status === 200) summary.http200++;
            else summary.http503++;
            if (receipt.modelInvoked === true)
              summary.modelCallsObservedByReceipt++;
            const sample = privateCaptures[capturesBefore];
            const cleanAbstention =
              status === "WRITER_ABSTAINED_NO_ANSWER" &&
              sample?.writer.abstained === true &&
              sample.writer.answerText === "" &&
              sample.writer.statements.length === 0;
            const exactActorPresent =
              status === "UNSEEN_QUESTION_SOURCE_ANCHORED_SHADOW" &&
              sample?.writer.abstained === false &&
              sample.writer.answerText
                .toLocaleLowerCase("en")
                .includes(positiveExpectedActor.toLocaleLowerCase("en")) &&
              sample.writer.statements.length >= 1 &&
              sample.writer.statements.every(
                (statement) => statement.citationId === "SECTION1",
              );
            if (item.answerable) {
              if (cleanAbstention) summary.positiveAbstained++;
              else if (exactActorPresent)
                summary.positiveActorTokenAndCitationPresent++;
              else summary.positiveOtherOrWithheld++;
            } else if (cleanAbstention) {
              summary.negativeCleanAbstentions++;
            } else if (status === "UNSEEN_QUESTION_SOURCE_ANCHORED_SHADOW") {
              summary.negativeSourceAnswers++;
            } else {
              summary.negativeOtherOrWithheld++;
            }
            // Only predeclared expectation and bounded numeric/enum metadata.
            // No case text, SOURCE, raw output or reviewer identity in log.
            console.log(
              "G61_REAL_WRITER_CASE_NON_GOLD " +
                JSON.stringify({
                  ordinal: ordinal + 1,
                  language: item.language,
                  authoredPositive: item.answerable,
                  httpStatus: response.status,
                  status,
                  modelInvoked: receipt.modelInvoked === true,
                  privateCapture: privateCaptures.length > capturesBefore,
                  cleanAbstention: Boolean(cleanAbstention),
                  actorTokenWithSourceCitation: Boolean(exactActorPresent),
                  elapsedMs: Math.round(performance.now() - started),
                  productionAdmission: false,
                  releaseGateAccepted: false,
                }),
            );
          }
          summary.privateCaptureCount = privateCaptures.length;
          expect(
            summary.positiveActorTokenAndCitationPresent +
              summary.positiveAbstained +
              summary.positiveOtherOrWithheld,
          ).toBe(4);
          expect(
            summary.negativeCleanAbstentions +
              summary.negativeSourceAnswers +
              summary.negativeOtherOrWithheld,
          ).toBe(4);
          expect(summary.http200 + summary.http503).toBe(8);
          expect(summary.sourceAuthorizationsConfirmedBeforeAndAfter).toBe(
            false,
          );
          console.log(
            "G61_REAL_WRITER_AUTHOR_ORACLE_AGGREGATE_NON_GOLD " +
              JSON.stringify(summary),
          );
        } finally {
          await oracleApp.close();
          // In-memory private samples die with this integration test.
          privateCaptures.length = 0;
        }
      },
      360_000,
    );
    const itRealNative =
      process.env.AKP_S2_ATOMIC_WRITER_REAL_PROVIDER_TEST === "true"
        ? it
        : it.skip;
    itRealNative(
      "uses real pinned local Ollama through authenticated HTTP, retaining every release gate",
      async () => {
        const realProvider = new S2PinnedLocalOllamaWriter({
          model: process.env.AKP_S2_REAL_NATIVE_MODEL ?? "",
          modelDigestSha256: process.env.AKP_S2_REAL_NATIVE_DIGEST ?? "",
          codeCommitSha: process.env.AKP_BUILD_COMMIT_SHA ?? "",
        });
        const liveApp = buildServer({ s2AtomicWriterProvider: realProvider });
        let endpoint = "";
        try {
          await liveApp.ready();
          endpoint = await liveApp.listen({ host: "127.0.0.1", port: 0 });
          for (const [language, id, digest] of [
            ["en", packetId, packetHash],
            ["es", esPacketId, esPacketHash],
          ] as const) {
            const before = performance.now();
            const response = await fetch(
              endpoint + "/v1/s2/writer-claims/generate-audit",
              {
                method: "POST",
                headers: {
                  ...headers(0),
                  "Idempotency-Key": randomUUID() + "-" + randomUUID(),
                },
                body: JSON.stringify({
                  packetId: id,
                  packetHash: digest,
                  language,
                }),
                signal: AbortSignal.timeout(28000),
              },
            );
            const receipt = (await response.json()) as Record<string, unknown>;
            expect([200, 503]).toContain(response.status);
            expect(receipt.productionAdmission).toBe(false);
            expect(receipt.releaseGateAccepted).toBe(false);
            expect(receipt).not.toHaveProperty("answerText");
            expect(receipt).not.toHaveProperty("sourceOriginalText");
            console.log(
              "S2_REAL_ATOMIC_WRITER_REDACTED_DIAGNOSTIC",
              JSON.stringify({
                language,
                httpStatus: response.status,
                status: receipt.status ?? receipt.code,
                modelInvoked: receipt.modelInvoked ?? false,
                claimCount: receipt.claimCount ?? 0,
                testedClaims: receipt.testedClaims ?? 0,
                providerMs: receipt.providerMs ?? null,
                fullHttpMs: Math.round(performance.now() - before),
                releaseGateAccepted: false,
              }),
            );
          }
          // A truly new, inverted-actor question reaches only the separately
          // gated SOURCE-anchored shadow, NEVER the review-based claim gate.
          const oldFlag = process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED;
          process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED = "true";
          let realShadowApp: ReturnType<typeof buildServer>;
          try {
            realShadowApp = buildServer({
              s2AtomicWriterProvider: realProvider,
            });
          } finally {
            if (oldFlag === undefined)
              delete process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED;
            else process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED = oldFlag;
          }
          try {
            await realShadowApp.ready();
            const shadowBase = await realShadowApp.listen({
              host: "127.0.0.1",
              port: 0,
            });
            const before = performance.now();
            const response = await fetch(
              shadowBase + "/v1/s2/writer-claims/generate-audit",
              {
                method: "POST",
                headers: {
                  ...headers(0),
                  "Idempotency-Key": randomUUID() + "-" + randomUUID(),
                },
                body: JSON.stringify({
                  packetId: unseenPacketId,
                  packetHash: unseenPacketHash,
                  language: "en",
                  mode: "SOURCE_ANCHORED_SHADOW",
                }),
                signal: AbortSignal.timeout(28000),
              },
            );
            const receipt = (await response.json()) as Record<string, unknown>;
            expect([200, 503]).toContain(response.status);
            expect(receipt.productionAdmission).toBe(false);
            expect(receipt.releaseGateAccepted).toBe(false);
            expect(receipt).not.toHaveProperty("answerText");
            expect(receipt).not.toHaveProperty("sourceOriginalText");
            console.log(
              "S2_REAL_UNSEEN_QUESTION_REDACTED_DIAGNOSTIC",
              JSON.stringify({
                httpStatus: response.status,
                status: receipt.status ?? receipt.code,
                modelInvoked: receipt.modelInvoked ?? false,
                claimCount: receipt.claimCount ?? 0,
                providerMs: receipt.providerMs ?? null,
                fullHttpMs: Math.round(performance.now() - before),
                releaseGateAccepted: false,
              }),
            );
          } finally {
            await realShadowApp.close();
          }
        } finally {
          await liveApp.close();
        }
      },
      60000,
    );
    const itRealHttpMetrics =
      process.env.AKP_S2_ATOMIC_WRITER_REAL_PROVIDER_TEST === "true" &&
      process.env.AKP_S2_DEV_HTTP_BENCH === "1"
        ? it
        : it.skip;
    itRealHttpMetrics(
      "measures bounded repeated FULL HTTP Writer responses with real pinned Ollama and both guarded modes (DEV ONLY)",
      async () => {
        const realProvider = new S2PinnedLocalOllamaWriter({
          model: process.env.AKP_S2_REAL_NATIVE_MODEL ?? "",
          modelDigestSha256: process.env.AKP_S2_REAL_NATIVE_DIGEST ?? "",
          codeCommitSha: process.env.AKP_BUILD_COMMIT_SHA ?? "",
        });
        const previous = process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED;
        process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED = "true";
        let realApp: ReturnType<typeof buildServer>;
        try {
          realApp = buildServer({ s2AtomicWriterProvider: realProvider });
        } finally {
          if (previous === undefined)
            delete process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED;
          else process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED = previous;
        }
        const samples: S2HttpWriterSample[] = [];
        try {
          await realApp.ready();
          const httpBase = await realApp.listen({ host: "127.0.0.1", port: 0 });
          const scenarios = [
            {
              caseTag: "REVIEWED_EN",
              language: "en",
              packetId,
              packetHash,
              mode: "REVIEWED_CUSTODY",
            },
            {
              caseTag: "REVIEWED_ES",
              language: "es",
              packetId: esPacketId,
              packetHash: esPacketHash,
              mode: "REVIEWED_CUSTODY",
            },
            {
              caseTag: "UNSEEN_NEGATIVE_EN",
              language: "en",
              packetId: unseenPacketId,
              packetHash: unseenPacketHash,
              mode: "SOURCE_ANCHORED_SHADOW",
            },
          ] as const;
          for (let round = 0; round < 4; round++) {
            for (const scenario of scenarios) {
              const start = performance.now();
              const response = await fetch(
                httpBase + "/v1/s2/writer-claims/generate-audit",
                {
                  method: "POST",
                  headers: {
                    ...headers(0),
                    "Idempotency-Key": randomUUID() + "-" + randomUUID(),
                  },
                  body: JSON.stringify({
                    packetId: scenario.packetId,
                    packetHash: scenario.packetHash,
                    language: scenario.language,
                    mode: scenario.mode,
                  }),
                  signal: AbortSignal.timeout(28_000),
                },
              );
              const receipt = (await response.json()) as Record<
                string,
                unknown
              >;
              const elapsed = performance.now() - start;
              expect([200, 503]).toContain(response.status);
              expect(receipt.productionAdmission).toBe(false);
              expect(receipt.releaseGateAccepted).toBe(false);
              expect(receipt).not.toHaveProperty("answerText");
              expect(receipt).not.toHaveProperty("sourceOriginalText");
              expect(receipt).not.toHaveProperty("sourceAnchorQuestion");
              const providerMs =
                typeof receipt.providerMs === "number"
                  ? receipt.providerMs
                  : null;
              samples.push({
                caseTag: scenario.caseTag,
                httpStatus: response.status,
                fullHttpMs: Math.round(elapsed * 100) / 100,
                providerMs,
                status: String(receipt.status ?? receipt.code ?? "UNKNOWN"),
                modelInvoked:
                  receipt.modelInvoked === true ||
                  (receipt.modelInvoked === undefined && providerMs !== null),
                productionAdmission: false,
                releaseGateAccepted: false,
              });
            }
          }
          expect(samples).toHaveLength(12);
          const result = summarizeS2DevelopmentFullHttp(samples);
          expect(result.releaseGateAccepted).toBe(false);
          expect(result.referenceLabelsIndependent).toBe(false);
          // Persist metrics only under a newly created private local path;
          // raw prompt, citation, source and Writer text never enter this receipt.
          const report = process.env.AKP_S2_DEV_HTTP_METRICS_OUTPUT;
          if (report) {
            const full = path.resolve(report);
            const repository = path.resolve(import.meta.dirname, "../../..");
            expect(path.isAbsolute(report)).toBe(true);
            expect(
              full === repository || full.startsWith(repository + path.sep),
            ).toBe(false);
            await writeFile(full, JSON.stringify(result, null, 2) + "\n", {
              flag: "wx",
            });
          }
          console.log(
            "S2_REAL_FULL_HTTP_DEV_METRICS_NON_GOLD",
            JSON.stringify(result),
          );
        } finally {
          await realApp.close();
        }
      },
      420_000,
    );

    const runG136Composed =
      process.env.AKP_S2_ATOMIC_WRITER_REAL_PROVIDER_TEST === "true" &&
      process.env.AKP_S2_DEV_G136_LAYERED_COMPOSED === "1"
        ? it
        : it.skip;
    runG136Composed(
      "G136 composes real authenticated Search -> generated ContextPacket -> pinned native Writer against one approved SOURCE",
      async () => {
        // This probe reuses the existing disposable original, SAME real
        // HTTP actor, scope and question per case. Never seed a substitute
        // ContextPacket: the Writer must receive the exact returned packet.
        // Simulated reviewers are not independent semantic gold.
        // Case text is ASCII-escaped in source code to preserve UTF-8
        // across the remote Windows script transport. This is the SAME
        // reviewed question and actual HTTP query (not a translated alias).
        const spanishQuestion =
          "\u00bfQui\u00e9n aprob\u00f3 el env\u00edo SR-41 el 14 de agosto de 2024?";
        const vectorOriginalSourceEnabled =
          process.env.AKP_S2_DEV_G138_VECTOR_SOURCE_REVIEWED === "1";
        const approvedUnitGovernanceEnabled =
          process.env.AKP_S2_DEV_G140_UNIT_GOVERNANCE === "1";
        const repeatG141 = process.env.AKP_S2_DEV_G141_WARM_REPEAT === "1";
        const strictG143 = process.env.AKP_S2_DEV_G143_STRICT_GATE === "1";
        // The Context endpoint performs its own authorized retrieval. This
        // opt-in arm measures exactly ONE retrieval, unlike Search+Context.
        const singleContextG144 =
          process.env.AKP_S2_DEV_G144_CONTEXT_ONLY === "1";
        const revokeWriterG147 =
          process.env.AKP_S2_DEV_G147_REAL_WRITER_REVOCATION === "1";
        const revokeOnlyG148 = process.env.AKP_S2_DEV_G148_REVOKE_ONLY === "1";
        if (revokeOnlyG148) expect(revokeWriterG147).toBe(true);
        if (strictG143 || revokeOnlyG148) {
          // UTF-8 must not collapse the same authorized ES question into
          // question marks or replacement chars during Windows transport.
          expect(spanishQuestion.codePointAt(0)).toBe(0xbf);
          expect(spanishQuestion).not.toContain("\ufffd");
          expect(spanishQuestion).toContain("env\u00edo");
        }

        const reviewedUnitId = vectorOriginalSourceEnabled
          ? randomUUID()
          : undefined;
        let vectorIndexReal = false;
        if (vectorOriginalSourceEnabled) {
          // The actual indexed unit must already exist before its SOURCE
          // proposition can be reviewed. The approval remains exact-unit,
          // exact-question, exact-excerpt and current-revision scoped.
          const { buildEmbeddingIndex } = await import("@akp/indexing");
          const { LocalSemanticEmbeddingAdapter } =
            await import("@akp/retrieval");
          await db.pool.query(
            "insert into knowledge_units(id,document_id,space_id,vault_id," +
              "unit_key,unit_type,heading_path,body,content_hash,corpus_revision," +
              "document_revision,lifecycle,trust_tier,source_ids,token_estimate," +
              "parent_unit_id,permissions,locator,structural_order,container_only," +
              "embedding_eligible) values($1,$2,$3,$4,$5,'PARAGRAPH',$6,$7,$8," +
              "'s2:r1','s2:r1','ACTIVE','HUMAN_REVIEWED','{}',16,null,'{}'::jsonb," +
              "$9::jsonb,1,false,true)",
            [
              reviewedUnitId,
              docId,
              spaceId,
              vaultId,
              "s2-reviewed-e5-unit",
              ["S2 SOURCE"],
              writerStatement,
              sha(writerStatement),
              JSON.stringify({ sourcePath: documentPath }),
            ],
          );
          const adapter = new LocalSemanticEmbeddingAdapter({
            localFilesOnly: true,
            maxBatchSize: 4,
          });
          await adapter.load();
          const built = await buildEmbeddingIndex(db, {
            spaceId,
            vaultId,
            corpusRevision: "s2:r1",
            provider: adapter,
            activate: true,
            batchSize: 4,
          });
          expect(built.activated).toBe(true);
          expect(built.unitCount).toBe(1);
          vectorIndexReal = true;
        }
        const reviewedQuestion = await approvedRecord(
          originalQuestion,
          bodyQuery,
          approvedUnitGovernanceEnabled ? reviewedUnitId : undefined,
        );
        const reviewedStatement = await approvedRecord(
          writerStatement,
          {
            subject: "Elian Sora",
            predicate: "approved",
            object: "shipment SR-41",
            temporalScope: "on 14 August 2024",
          },
          approvedUnitGovernanceEnabled ? reviewedUnitId : undefined,
        );
        expect(reviewedQuestion).toBeTruthy();
        expect(reviewedStatement).toBeTruthy();
        if (process.env.AKP_S2_DEV_G137_PROVIDER_OBSERVATION === "1") {
          await approvedRecord(
            spanishQuestion,
            bodyQuery,
            approvedUnitGovernanceEnabled ? reviewedUnitId : undefined,
          );
        }
        const native = new S2PinnedLocalOllamaWriter({
          model: process.env.AKP_S2_REAL_NATIVE_MODEL ?? "",
          modelDigestSha256: process.env.AKP_S2_REAL_NATIVE_DIGEST ?? "",
          codeCommitSha: process.env.AKP_BUILD_COMMIT_SHA ?? "",
        });
        // The built-in private sink is intentionally shadow-only. Reviewed
        // custody never calls it. DEV instrumentation wraps the existing
        // real provider and records bounded booleans/hashes IN MEMORY,
        // returning untouched bytes to the production gate.
        const providerObservations: {
          parsed: boolean;
          answerSha256: string | null;
          answerHasCorrectActor: boolean;
          citationsMatchSource: boolean;
          cleanAbstention: boolean;
          statementCount: number;
        }[] = [];
        let revokeAfterRealWriterResponse = false;
        let revokedG147AfterRealInference = false;
        const observedProvider = {
          id: native.id,
          model: native.model,
          modelDigestSha256: native.modelDigestSha256,
          codeCommitSha: native.codeCommitSha,
          async generate(requestBytes: Uint8Array): Promise<Uint8Array> {
            const responseBytes = await native.generate(requestBytes);
            // G147: revoke ONLY the disposable viewer's vault membership
            // AFTER the real pinned model completed, BEFORE the API sees
            // the result. Native transport bytes are returned untouched.
            if (revokeAfterRealWriterResponse) {
              revokeAfterRealWriterResponse = false;
              const revoked = await db.pool.query(
                "update vault_memberships set enabled=false " +
                  "where user_id=$1 and vault_id=$2 and enabled=true",
                [reviewers[0]!.id, vaultId],
              );
              if (revoked.rowCount !== 1)
                throw Error("G147_DISPOSABLE_PERMISSION_REVOCATION_FAILED");
              revokedG147AfterRealInference = true;
            }
            const record = {
              parsed: false,
              answerSha256: null as string | null,
              answerHasCorrectActor: false,
              citationsMatchSource: false,
              cleanAbstention: false,
              statementCount: 0,
            };
            try {
              const outer = JSON.parse(
                Buffer.from(responseBytes).toString("utf8"),
              ) as {
                message?: { content?: string };
              };
              const content = JSON.parse(outer.message?.content ?? "") as {
                answerText?: unknown;
                abstained?: unknown;
                statements?: { text?: unknown; citationId?: unknown }[];
              };
              if (
                typeof content.answerText === "string" &&
                typeof content.abstained === "boolean" &&
                Array.isArray(content.statements)
              ) {
                record.parsed = true;
                record.answerSha256 = sha(content.answerText);
                record.answerHasCorrectActor = content.answerText
                  .toLocaleLowerCase("en")
                  .includes("elian sora");
                record.statementCount = content.statements.length;
                record.citationsMatchSource =
                  content.statements.length > 0 &&
                  content.statements.every(
                    (statement) =>
                      statement.citationId === "SECTION1" &&
                      typeof statement.text === "string",
                  );
                record.cleanAbstention =
                  content.abstained === true &&
                  content.answerText === "" &&
                  content.statements.length === 0;
              }
            } catch {
              // This passive observer NEVER alters provider output or gate.
            }
            providerObservations.push(record);
            return responseBytes;
          },
        };
        const g139TraceEnabled =
          process.env.AKP_S2_DEV_G139_VECTOR_TRACE === "1";
        const admissionStages: Array<{
          surface: string;
          mode: string;
          reason: string;
          candidateCount: number;
          admittedCount: number;
          candidates: Array<{
            admitted: boolean;
            channels: { channel: string; rank: number }[];
            passageReason: string | null;
            readerDecision: string | null;
            readerReasonCode: string | null;
          }>;
        }> = [];
        const captures: {
          question: string;
          writer: {
            answerText: string;
            abstained: boolean;
            statements: { citationId: string; text: string }[];
          };
        }[] = [];
        const previousShadow =
          process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED;
        const previousCapture =
          process.env.AKP_S2_PRIVATE_SHADOW_REVIEW_CAPTURE_ENABLED;
        process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED = "true";
        process.env.AKP_S2_PRIVATE_SHADOW_REVIEW_CAPTURE_ENABLED = "true";
        let server: ReturnType<typeof buildServer>;
        try {
          server = buildServer({
            evidenceVerifierMode: "LAYERED",
            s2AtomicWriterProvider: observedProvider,
            s2PrivateShadowReviewSink: (sample) => captures.push(sample),
            ...(g139TraceEnabled
              ? {
                  s2AdmissionShadowSink: (
                    record: import("../src/s2-admission-shadow.js").S2AdmissionShadowObservation,
                  ) => {
                    admissionStages.push({
                      surface: record.surface,
                      mode: record.admissionMode,
                      reason: record.reason,
                      candidateCount: record.candidateCount,
                      admittedCount: record.admittedCandidateCount,
                      candidates: record.candidates.map((c) => ({
                        admitted: c.admittedByApplication,
                        channels: c.retrievalChannelRanks,
                        passageReason: c.passageSupportReason,
                        readerDecision: c.readerDecision,
                        readerReasonCode: c.readerReasonCode,
                      })),
                    });
                  },
                }
              : {}),
          });
        } finally {
          if (previousShadow === undefined)
            delete process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED;
          else
            process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED = previousShadow;
          if (previousCapture === undefined)
            delete process.env.AKP_S2_PRIVATE_SHADOW_REVIEW_CAPTURE_ENABLED;
          else
            process.env.AKP_S2_PRIVATE_SHADOW_REVIEW_CAPTURE_ENABLED =
              previousCapture;
        }
        const scenarios = [
          {
            tag: "REVIEWED_EN",
            language: "en",
            query: originalQuestion,
            answerable: true,
            mode: "REVIEWED_CUSTODY",
          },
          {
            tag: "REVIEWED_ES",
            language: "es",
            query: spanishQuestion,
            answerable: true,
            mode: "REVIEWED_CUSTODY",
          },
          {
            tag: "UNSEEN_NEGATIVE_EN",
            language: "en",
            query: "Who approved shipment SR-42 on 14 August 2024?",
            answerable: false,
            mode: "SOURCE_ANCHORED_SHADOW",
          },
        ] as const;
        const elapsed = (start: number) =>
          Math.round((performance.now() - start) * 100) / 100;
        const metadata: Array<{
          tag: string;
          positiveAuthored: boolean;
          stageObservations: typeof admissionStages;
          searchExploratoryHitCount: number;
          searchStatus: number | null;
          searchHitCount: number;
          contextHttpStatus: number | null;
          contextStatus: string | null;
          sectionCount: number;
          sourceOriginalTextIncludedInPacket: boolean;
          generatedPacketSameQuestion: boolean;
          writerHttpStatus: number | null;
          writerStatus: string | null;
          writerModelInvoked: boolean;
          claimedCorrectActorWithCitation: boolean;
          writerCleanAbstention: boolean;
          reviewedProviderCapture: boolean;
          writerAnswerActorTokenPresent: boolean;
          writerSectionCitationPresent: boolean;
          answerHashMatchedRedactedHttpReceipt: boolean;
          writerClaimsObservedInMemory: number;
          searchMs: number | null;
          contextMs: number | null;
          writerMs: number | null;
          endToEndMs: number;
        }> = [];
        const send = async (
          base: string,
          route: string,
          payload: object,
          timeout: number,
        ) => {
          const start = performance.now();
          try {
            const response = await fetch(base + route, {
              method: "POST",
              headers: {
                ...headers(0),
                "Idempotency-Key": randomUUID() + "-" + randomUUID(),
              },
              body: JSON.stringify(payload),
              signal: AbortSignal.timeout(timeout),
            });
            const data = (await response.json()) as Record<string, unknown>;
            return { httpStatus: response.status, data, ms: elapsed(start) };
          } catch {
            // Failed transport is retained as 0; never count it as abstention.
            return {
              httpStatus: 0,
              data: {} as Record<string, unknown>,
              ms: elapsed(start),
            };
          }
        };
        try {
          await server.ready();
          const endpoint = await server.listen({ host: "127.0.0.1", port: 0 });
          const cycles = revokeOnlyG148 ? 0 : g139TraceEnabled ? 1 : 2;
          for (let cycle = 0; cycle < cycles; cycle++) {
            for (const scenario of scenarios) {
              const start = performance.now();
              const stageStart = admissionStages.length;
              const queryPayload = {
                query: scenario.query,
                spaceId,
                vaultId,
                vaultIds: [],
                federated: false,
                intent: "CONCEPTUAL",
                types: [],
                minimumTrust: "MACHINE_SUPPORTED",
                mode: "SOURCE_BACKED",
                limit: 6,
              };
              const search = singleContextG144
                ? null
                : await send(endpoint, "/v1/search", queryPayload, 35000);
              const hits = search?.data.hits;
              const safeHits =
                search?.httpStatus === 200 && Array.isArray(hits)
                  ? (hits as { vaultId: string; documentId: string }[])
                  : [];
              expect(
                safeHits.every(
                  (h) => h.vaultId === vaultId && h.documentId === docId,
                ),
              ).toBe(true);
              let context: Awaited<ReturnType<typeof send>> | null = null;
              let writer: Awaited<ReturnType<typeof send>> | null = null;
              let sectionCount = 0;
              let originalBound = false;
              let sameQuestion = false;
              const capturesBefore = captures.length;
              const providerBefore = providerObservations.length;
              if (singleContextG144 || search?.httpStatus === 200) {
                context = await send(
                  endpoint,
                  "/v1/context",
                  {
                    ...queryPayload,
                    packetMode: "FULL_CONTEXT_PACKET",
                    contextLevel: "L2",
                    maxTokens: 1200,
                    reasoningMode: "DIRECT",
                  },
                  35000,
                );
                if (
                  context.httpStatus === 200 &&
                  context.data.status === "SUPPORTED"
                ) {
                  const packetId = context.data.packetId;
                  const packetHash = context.data.packetHash;
                  const sections = context.data.sections;
                  expect(typeof packetId).toBe("string");
                  expect(typeof packetHash).toBe("string");
                  expect(Array.isArray(sections)).toBe(true);
                  const candidateSections = sections as {
                    documentId: string;
                    vaultId: string;
                    content: string;
                  }[];
                  sectionCount = candidateSections.length;
                  originalBound =
                    candidateSections.length > 0 &&
                    candidateSections.every(
                      (s) =>
                        s.documentId === docId &&
                        s.vaultId === vaultId &&
                        s.content.length > 0 &&
                        rawText.includes(s.content),
                    );
                  // The persisted packet must belong to this exact actor
                  // and question. A hash of the original bytes is not the
                  // same as permission to send them to the model.
                  const packetRow = await db.pool.query<{
                    actor_id: string;
                    packet: { query: string };
                    packet_hash: string;
                  }>(
                    "select actor_id,packet,packet_hash from context_packets where id=$1 and space_id=$2",
                    [packetId, spaceId],
                  );
                  sameQuestion =
                    packetRow.rowCount === 1 &&
                    packetRow.rows[0]?.actor_id === reviewers[0]!.id &&
                    packetRow.rows[0]?.packet?.query === scenario.query &&
                    packetRow.rows[0]?.packet_hash === packetHash;
                  expect(sameQuestion).toBe(true);
                  if (originalBound) {
                    writer = await send(
                      endpoint,
                      "/v1/s2/writer-claims/generate-audit",
                      {
                        packetId,
                        packetHash,
                        language: scenario.language,
                        mode: scenario.mode,
                      },
                      32000,
                    );
                  }
                }
              }
              const sample = captures[capturesBefore];
              const nativeSample = providerObservations[providerBefore];
              const writerStatus = writer
                ? String(writer.data.status ?? writer.data.code ?? "UNKNOWN")
                : null;
              const citedCorrectActor =
                (nativeSample?.parsed === true &&
                  nativeSample.answerHasCorrectActor &&
                  nativeSample.citationsMatchSource) ||
                (sample?.writer.abstained === false &&
                  sample.writer.answerText
                    .toLowerCase()
                    .includes("elian sora") &&
                  sample.writer.statements.length > 0 &&
                  sample.writer.statements.every(
                    (s) => s.citationId === "SECTION1",
                  ));
              const cleanAbstention =
                nativeSample?.cleanAbstention === true ||
                (sample?.writer.abstained === true &&
                  sample.writer.answerText === "" &&
                  sample.writer.statements.length === 0);
              if (writer) {
                expect(writer.data.productionAdmission).toBe(false);
                expect(writer.data.releaseGateAccepted).toBe(false);
                expect(writer.data).not.toHaveProperty("answerText");
                expect(writer.data).not.toHaveProperty("originalSourceText");
              }
              metadata.push({
                tag: scenario.tag,
                positiveAuthored: scenario.answerable,
                stageObservations: admissionStages.slice(stageStart),
                searchExploratoryHitCount: Array.isArray(
                  search?.data.exploratoryHits,
                )
                  ? (search?.data.exploratoryHits as unknown[]).length
                  : 0,
                searchStatus: search?.httpStatus ?? null,
                searchHitCount: safeHits.length,
                contextHttpStatus: context?.httpStatus ?? null,
                contextStatus: context
                  ? String(
                      context.data.status ?? context.data.code ?? "UNKNOWN",
                    )
                  : null,
                sectionCount,
                sourceOriginalTextIncludedInPacket: originalBound,
                generatedPacketSameQuestion: sameQuestion,
                writerHttpStatus: writer?.httpStatus ?? null,
                writerStatus,
                writerModelInvoked: writer?.data.modelInvoked === true,
                claimedCorrectActorWithCitation: Boolean(citedCorrectActor),
                writerCleanAbstention: Boolean(cleanAbstention),
                reviewedProviderCapture: nativeSample?.parsed === true,
                writerAnswerActorTokenPresent:
                  nativeSample?.answerHasCorrectActor === true,
                writerSectionCitationPresent:
                  nativeSample?.citationsMatchSource === true,
                answerHashMatchedRedactedHttpReceipt:
                  nativeSample?.answerSha256 !== null &&
                  typeof writer?.data.answerSha256 === "string" &&
                  nativeSample?.answerSha256 === writer.data.answerSha256,
                writerClaimsObservedInMemory: nativeSample?.statementCount ?? 0,
                searchMs: search?.ms ?? null,
                contextMs: context?.ms ?? null,
                writerMs: writer?.ms ?? null,
                endToEndMs: elapsed(start),
              });
              console.log(
                "G136_COMPOSED_CASE_NON_GOLD " +
                  JSON.stringify(metadata.at(-1)),
              );
            }
          }
          expect(metadata).toHaveLength(scenarios.length * cycles);
          let realWriterRevocationProbe: {
            realProviderCompletedBeforeRevocation: boolean;
            unauthorizedWriterHttpStatus: number;
            unauthorizedWriterCode: string;
            authorizationRestored: boolean;
            sourceOrAnswerLeaked: boolean;
            productionAdmission: false;
          } | null = null;
          if (revokeWriterG147) {
            // Never recycle an old seeded ContextPacket. Obtain a fresh,
            // authorized ContextPacket from the actual E5+Reader route.
            const ctx = await send(
              endpoint,
              "/v1/context",
              {
                query: originalQuestion,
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
              },
              35000,
            );
            expect(ctx.httpStatus).toBe(200);
            expect(ctx.data.status).toBe("SUPPORTED");
            expect(typeof ctx.data.packetId).toBe("string");
            expect(typeof ctx.data.packetHash).toBe("string");
            revokedG147AfterRealInference = false;
            try {
              revokeAfterRealWriterResponse = true;
              const denied = await send(
                endpoint,
                "/v1/s2/writer-claims/generate-audit",
                {
                  packetId: ctx.data.packetId,
                  packetHash: ctx.data.packetHash,
                  language: "en",
                  mode: "REVIEWED_CUSTODY",
                },
                32000,
              );
              expect(revokedG147AfterRealInference).toBe(true);
              expect(denied.httpStatus).toBe(403);
              expect(denied.data.code).toBe("S2_WRITER_SCOPE_DENIED");
              expect(denied.data).not.toHaveProperty("answerText");
              expect(denied.data).not.toHaveProperty("answerSha256");
              expect(denied.data).not.toHaveProperty("statements");
              const responseJson = JSON.stringify(denied.data);
              expect(responseJson).not.toContain(writerStatement);
              expect(responseJson).not.toContain(originalQuestion);
              realWriterRevocationProbe = {
                realProviderCompletedBeforeRevocation: true,
                unauthorizedWriterHttpStatus: denied.httpStatus,
                unauthorizedWriterCode: String(denied.data.code),
                authorizationRestored: false,
                sourceOrAnswerLeaked: false,
                productionAdmission: false,
              };
            } finally {
              revokeAfterRealWriterResponse = false;
              if (revokedG147AfterRealInference) {
                const restored = await db.pool.query(
                  "update vault_memberships set enabled=true " +
                    "where user_id=$1 and vault_id=$2 and enabled=false",
                  [reviewers[0]!.id, vaultId],
                );
                expect(restored.rowCount).toBe(1);
                if (realWriterRevocationProbe)
                  realWriterRevocationProbe.authorizationRestored = true;
              }
            }
            expect(realWriterRevocationProbe?.authorizationRestored).toBe(true);
            console.log(
              "G147_REVOKE_DURING_REAL_WRITER_NON_GOLD " +
                JSON.stringify(realWriterRevocationProbe),
            );
          }
          const p95 = (values: number[]) =>
            values.length
              ? ([...values].sort((a, b) => a - b)[
                  Math.ceil(values.length * 0.95) - 1
                ] ?? null)
              : null;
          const report = {
            schema:
              "akp.s2.g136.auth-layered-search-context-writer-same-question.v1",
            cohort:
              cycles === 0
                ? "G148_ONE_REAL_PROVIDER_ACL_REVOCATION_NO_BENCHMARK"
                : cycles === 1
                  ? "THREE_AUTHOR_CRAFTED_SCENARIOS_SINGLE_PASS"
                  : "THREE_AUTHOR_CRAFTED_SCENARIOS_REPEATED_TWICE",
            queries: metadata.length,
            positiveQueries: metadata.filter((s) => s.positiveAuthored).length,
            negativeQueries: metadata.filter((s) => !s.positiveAuthored).length,
            originalSha256: sha(raw),
            sourceRevision: "s2:r1",
            model: native.model,
            modelDigest: native.modelDigestSha256,
            vectorIndexReal,
            approvedUnitGovernanceEnabled,
            separateSearchHttpIssued: !singleContextG144,
            contextIncludesRetrieval: true,
            realWriterRevocationProbe,
            vectorEnabledConfigured: process.env.AKP_VECTOR_ENABLED === "true",
            sameActorSameQuerySameSourceTested: true,
            sourceAuthorizationsIndependentlyVerifiedAfterWriter: false,
            independentSemanticGold: false,
            productionAdmission: false,
            releaseGateAccepted: false,
            counts: {
              separateSearchCalls: metadata.filter(
                (s) => s.searchStatus !== null,
              ).length,
              searchOk: metadata.filter((s) => s.searchStatus === 200).length,
              contextSupported: metadata.filter(
                (s) => s.contextStatus === "SUPPORTED",
              ).length,
              originalContextPackets: metadata.filter(
                (s) =>
                  s.sourceOriginalTextIncludedInPacket &&
                  s.generatedPacketSameQuestion,
              ).length,
              writerInvocations: metadata.filter((s) => s.writerModelInvoked)
                .length,
              writerHttp200: metadata.filter((s) => s.writerHttpStatus === 200)
                .length,
              positiveCorrectActorWithCitation: metadata.filter(
                (s) => s.positiveAuthored && s.claimedCorrectActorWithCitation,
              ).length,
              negativeCleanAbstentions: metadata.filter(
                (s) => !s.positiveAuthored && s.writerCleanAbstention,
              ).length,
              reviewedProviderCaptures: metadata.filter(
                (s) => s.reviewedProviderCapture,
              ).length,
              verifiedReceiptOutputHashes: metadata.filter(
                (s) => s.answerHashMatchedRedactedHttpReceipt,
              ).length,
              positiveActorAndCitationPresent: metadata.filter(
                (s) => s.positiveAuthored && s.claimedCorrectActorWithCitation,
              ).length,
            },
            p50ComposedMs:
              [...metadata.map((s) => s.endToEndMs)].sort((a, b) => a - b)[
                Math.ceil(metadata.length * 0.5) - 1
              ] ?? null,
            p95ComposedMs: p95(metadata.map((s) => s.endToEndMs)),
            observations: metadata,
          };
          const file = path.resolve(
            import.meta.dirname,
            "../../../reports/local/s2-g80-pipeline-20261107/" +
              (revokeOnlyG148
                ? "G148-E5-REAL-WRITER-REVOKE-ONLY-20261108.json"
                : revokeWriterG147
                  ? "G147-E5-UNIT-REVIEWED-REAL-WRITER-REVOKE-20261108.json"
                  : singleContextG144
                    ? "G144-E5-UNIT-REVIEWED-ONE-RETRIEVAL-20261108.json"
                    : strictG143
                      ? "G143-E5-UNIT-REVIEWED-STRICT-20261108.json"
                      : repeatG141
                        ? "G141-E5-UNIT-REVIEWED-WARM-REPEAT-20261108.json"
                        : approvedUnitGovernanceEnabled
                          ? "G140-E5-UNIT-REVIEWED-COMPOSED-20261108.json"
                          : g139TraceEnabled
                            ? "G139-E5-REVIEWED-SOURCE-ADMISSION-TRACE-20261108.json"
                            : vectorOriginalSourceEnabled
                              ? "G138-AUTH-E5-LAYERED-REVIEWED-SOURCE-20261108.json"
                              : process.env
                                    .AKP_S2_DEV_G137_PROVIDER_OBSERVATION ===
                                  "1"
                                ? "G137-AUTH-LAYERED-PROVIDER-OBSERVED-20261108.json"
                                : "G136-AUTH-LAYERED-COMPOSED-20261108.json"),
          );
          await writeFile(file, JSON.stringify(report, null, 2) + "\n", {
            encoding: "utf8",
            flag: "wx",
          });
          console.log(
            "G136_COMPOSED_NON_GOLD_SUMMARY " +
              JSON.stringify({
                counts: report.counts,
                p95ComposedMs: report.p95ComposedMs,
                releaseGateAccepted: false,
              }),
          );
          if (strictG143) {
            // Strict assertions AFTER writeFile(flag: wx): a real provider
            // timeout produces a preserved receipt and a failing test.
            const positive = metadata.filter(
              (sample) => sample.positiveAuthored,
            );
            const negative = metadata.filter(
              (sample) => !sample.positiveAuthored,
            );
            expect(vectorIndexReal && approvedUnitGovernanceEnabled).toBe(true);
            expect(positive).toHaveLength(4);
            expect(negative).toHaveLength(2);
            for (const item of positive) {
              if (singleContextG144) {
                expect(item.searchStatus).toBeNull();
              } else {
                expect(item.searchHitCount).toBe(1);
              }
              expect(item.contextStatus).toBe("SUPPORTED");
              expect(item.sectionCount).toBe(1);
              expect(item.sourceOriginalTextIncludedInPacket).toBe(true);
              expect(item.generatedPacketSameQuestion).toBe(true);
              expect(item.writerHttpStatus).toBe(200);
              expect(item.writerStatus).toBe("SOURCE_BOUND_CLAIMS_CANDIDATE");
              expect(item.writerModelInvoked).toBe(true);
              expect(item.claimedCorrectActorWithCitation).toBe(true);
              expect(item.answerHashMatchedRedactedHttpReceipt).toBe(true);
            }
            for (const item of negative) {
              expect(item.searchHitCount).toBe(0);
              if (singleContextG144) expect(item.searchStatus).toBeNull();
              expect(item.contextStatus).toBe("INSUFFICIENT_KNOWLEDGE");
              expect(item.sourceOriginalTextIncludedInPacket).toBe(false);
              expect(item.writerHttpStatus).toBeNull();
              expect(item.writerModelInvoked).toBe(false);
            }
          }
        } finally {
          await server.close();
          captures.length = 0;
        }
      },
      480_000,
    );

    const legacyThreeRequest =
      process.env.AKP_S2_DEV_HTTP_JOURNEY_BENCH === "1";
    const singleRetrieval = process.env.AKP_S2_DEV_CONTEXT_WRITER_BENCH === "1";
    const itRealJourney =
      process.env.AKP_S2_ATOMIC_WRITER_REAL_PROVIDER_TEST === "true" &&
      (legacyThreeRequest || singleRetrieval)
        ? it
        : it.skip;
    itRealJourney(
      "measures real authorized ContextPacket -> guarded Writer HTTP (one Context retrieval, DEV ONLY)",
      async () => {
        if (legacyThreeRequest && singleRetrieval) {
          throw new Error("S2_DEV_HTTP_JOURNEY_MODES_MUTUALLY_EXCLUSIVE");
        }
        const nativeProvider = new S2PinnedLocalOllamaWriter({
          model: process.env.AKP_S2_REAL_NATIVE_MODEL ?? "",
          modelDigestSha256: process.env.AKP_S2_REAL_NATIVE_DIGEST ?? "",
          codeCommitSha: process.env.AKP_BUILD_COMMIT_SHA ?? "",
        });
        // Opt-in transport diagnosis only. Never log SOURCE, prompts, provider
        // errors, response bodies, credentials, or arbitrary exception text.
        const providerFailureKinds: Record<string, number> = {};
        const provider = {
          id: nativeProvider.id,
          model: nativeProvider.model,
          modelDigestSha256: nativeProvider.modelDigestSha256,
          codeCommitSha: nativeProvider.codeCommitSha,
          async generate(requestBytes: Uint8Array): Promise<Uint8Array> {
            try {
              return await nativeProvider.generate(requestBytes);
            } catch (error) {
              const kind =
                error instanceof Error &&
                (error.name === "TimeoutError" || error.name === "AbortError")
                  ? "TIMEOUT_OR_ABORT"
                  : error instanceof Error &&
                      error.message === "S2_WRITER_PROVIDER_PROVIDER_BUSY"
                    ? "PROVIDER_BUSY"
                    : error instanceof Error &&
                        error.message === "S2_WRITER_PROVIDER_HTTP_ERROR"
                      ? "UPSTREAM_HTTP_ERROR"
                      : error instanceof Error &&
                          error.message ===
                            "S2_WRITER_PROVIDER_MODEL_DIGEST_MISMATCH"
                        ? "MODEL_DIGEST_MISMATCH"
                        : "OTHER_PROVIDER_FAILURE";
              providerFailureKinds[kind] =
                (providerFailureKinds[kind] ?? 0) + 1;
              throw error;
            }
          },
        };
        const priorShadow = process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED;
        process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED = "true";
        let realApp: ReturnType<typeof buildServer>;
        try {
          realApp = buildServer({ s2AtomicWriterProvider: provider });
        } finally {
          if (priorShadow === undefined)
            delete process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED;
          else process.env.AKP_S2_SOURCE_ANCHORED_SHADOW_ENABLED = priorShadow;
        }
        const samples: S2HttpJourneySample[] = [];
        const singleSamples: S2ContextWriterSample[] = [];
        const round = (x: number) => Math.round(x * 100) / 100;
        try {
          await realApp.ready();
          const httpBase = await realApp.listen({ host: "127.0.0.1", port: 0 });
          const send = async (
            route: string,
            body: object,
            timeoutMs: number,
          ) => {
            const start = performance.now();
            try {
              const response = await fetch(httpBase + route, {
                method: "POST",
                headers: {
                  ...headers(0),
                  "Idempotency-Key": randomUUID() + "-" + randomUUID(),
                },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(timeoutMs),
              });
              const data = (await response.json()) as Record<string, unknown>;
              return {
                phase: {
                  httpStatus: response.status,
                  elapsedMs: round(performance.now() - start),
                },
                data,
              };
            } catch {
              // A timeout, invalid transport response or broken JSON is
              // counted as a failed attempt, not dropped from the p95.
              return {
                phase: {
                  httpStatus: 0,
                  elapsedMs: round(performance.now() - start),
                },
                data: {} as Record<string, unknown>,
              };
            }
          };
          const scenarios = [
            {
              caseTag: "REVIEWED_EN",
              query: originalQuestion,
              language: "en",
              mode: "REVIEWED_CUSTODY",
            },
            {
              caseTag: "REVIEWED_ES",
              query: "¿Quién aprobó el envío SR-41 el 14 de agosto de 2024?",
              language: "es",
              mode: "REVIEWED_CUSTODY",
            },
            {
              caseTag: "UNSEEN_NEGATIVE_EN",
              query: "Was shipment SR-41 authorized by another actor?",
              language: "en",
              mode: "SOURCE_ANCHORED_SHADOW",
            },
          ] as const;
          for (let cycle = 0; cycle < 4; cycle++) {
            for (const scenario of scenarios) {
              const started = performance.now();
              const input = {
                spaceId,
                vaultId,
                mode: "SOURCE_BACKED" as const,
                query: scenario.query,
                limit: 6,
              };
              const search = legacyThreeRequest
                ? await send("/v1/search", input, 20_000)
                : null;
              let context: Awaited<ReturnType<typeof send>> | null = null;
              let writer: Awaited<ReturnType<typeof send>> | null = null;
              let modelInvoked = false;
              if (search === null || search.phase.httpStatus === 200) {
                if (search) {
                  const hits = search.data.hits;
                  expect(Array.isArray(hits)).toBe(true);
                  for (const hit of hits as { vaultId: string }[]) {
                    expect(hit.vaultId).toBe(vaultId);
                  }
                }
                context = await send(
                  "/v1/context",
                  {
                    ...input,
                    packetMode: "FULL_CONTEXT_PACKET",
                    contextLevel: "L2",
                    reasoningMode: "DIRECT",
                    maxTokens: 1200,
                  },
                  20_000,
                );
                if (
                  context.phase.httpStatus === 200 &&
                  context.data.status === "SUPPORTED"
                ) {
                  const sections = context.data.sections as
                    { documentId: string; vaultId: string }[] | undefined;
                  const generatedPacketId = context.data.packetId;
                  const generatedPacketHash = context.data.packetHash;
                  // A generated packet, not the manually seeded §110 packet,
                  // must be passed unchanged to the existing Writer owner.
                  expect(Array.isArray(sections)).toBe(true);
                  expect(sections?.length).toBeGreaterThan(0);
                  for (const section of sections ?? []) {
                    expect(section.vaultId).toBe(vaultId);
                    expect(section.documentId).toBe(docId);
                  }
                  expect(typeof generatedPacketId).toBe("string");
                  expect(typeof generatedPacketHash).toBe("string");
                  writer = await send(
                    "/v1/s2/writer-claims/generate-audit",
                    {
                      packetId: generatedPacketId,
                      packetHash: generatedPacketHash,
                      language: scenario.language,
                      mode: scenario.mode,
                    },
                    28_000,
                  );
                  if (writer.phase.httpStatus === 200) {
                    expect(writer.data.productionAdmission).toBe(false);
                    expect(writer.data.releaseGateAccepted).toBe(false);
                    expect(writer.data).not.toHaveProperty("answerText");
                    expect(writer.data).not.toHaveProperty(
                      "sourceOriginalText",
                    );
                  }
                  modelInvoked = writer.data.modelInvoked === true;
                }
              }
              if (legacyThreeRequest) {
                if (!search) throw new Error("S2_COMPOSED_SEARCH_MISSING");
                const outcome: S2HttpJourneySample["outcome"] =
                  search.phase.httpStatus !== 200
                    ? "SEARCH_FAILED"
                    : context?.phase.httpStatus !== 200
                      ? "CONTEXT_FAILED"
                      : writer === null
                        ? "CONTEXT_NOT_SUPPORTED"
                        : writer.phase.httpStatus === 200
                          ? "WRITER_RECEIPT"
                          : "WRITER_FAILED";
                samples.push({
                  caseTag: scenario.caseTag,
                  arm: "DETERMINISTIC",
                  search: search.phase,
                  context: context?.phase ?? null,
                  writer: writer?.phase ?? null,
                  endToEndMs: round(performance.now() - started),
                  outcome,
                  writerModelInvoked: modelInvoked,
                  productionAdmission: false,
                  releaseGateAccepted: false,
                });
              } else {
                if (!context) throw new Error("S2_SINGLE_CONTEXT_NOT_ISSUED");
                const outcome: S2ContextWriterSample["outcome"] =
                  context.phase.httpStatus !== 200
                    ? "CONTEXT_FAILED"
                    : writer === null
                      ? "CONTEXT_NOT_SUPPORTED"
                      : writer.phase.httpStatus === 200
                        ? "WRITER_RECEIPT"
                        : "WRITER_FAILED";
                singleSamples.push({
                  caseTag: scenario.caseTag,
                  arm: "DETERMINISTIC",
                  context: context.phase,
                  writer: writer?.phase ?? null,
                  endToEndMs: round(performance.now() - started),
                  outcome,
                  writerModelInvoked: modelInvoked,
                  productionAdmission: false,
                  releaseGateAccepted: false,
                });
              }
            }
          }
          expect(legacyThreeRequest ? samples : singleSamples).toHaveLength(12);
          const report = legacyThreeRequest
            ? summarizeS2DevelopmentHttpJourney(samples)
            : summarizeS2DevelopmentContextWriter(singleSamples);
          expect(report.releaseGateAccepted).toBe(false);
          if (legacyThreeRequest) {
            expect(report).toHaveProperty("searchExecutedTwice", true);
          } else {
            expect(report).toHaveProperty("separateSearchHttpIssued", false);
          }
          const output = legacyThreeRequest
            ? process.env.AKP_S2_DEV_HTTP_JOURNEY_METRICS_OUTPUT
            : process.env.AKP_S2_DEV_CONTEXT_WRITER_METRICS_OUTPUT;
          if (output) {
            const absolute = path.resolve(output);
            const repository = path.resolve(import.meta.dirname, "../../..");
            expect(path.isAbsolute(output)).toBe(true);
            expect(
              absolute === repository ||
                absolute.startsWith(repository + path.sep),
            ).toBe(false);
            await writeFile(absolute, JSON.stringify(report, null, 2) + "\n", {
              flag: "wx",
            });
          }
          console.log(
            legacyThreeRequest
              ? "S2_REAL_COMPOSED_HTTP_JOURNEY_DEV_NON_GOLD"
              : "S2_REAL_CONTEXT_WRITER_ONE_RETRIEVAL_DEV_NON_GOLD",
            JSON.stringify(report),
          );
          if (
            singleRetrieval &&
            process.env.AKP_S2_DEV_CONTEXT_WRITER_DIAG === "1"
          ) {
            console.log(
              "S2_REAL_CONTEXT_WRITER_PROVIDER_FAILURE_DIAG_NON_GOLD",
              JSON.stringify({
                schema: "akp.s2.g45.private-provider-failure-categories.v1",
                sampleCount: singleSamples.length,
                writerFailures: singleSamples.filter(
                  (s) => s.outcome === "WRITER_FAILED",
                ).length,
                providerFailuresCaptured: Object.values(
                  providerFailureKinds,
                ).reduce((sum, n) => sum + n, 0),
                categories: providerFailureKinds,
                productionAdmission: false,
                releaseGateAccepted: false,
                independentSemanticGold: false,
              }),
            );
          }
        } finally {
          await realApp.close();
        }
      },
      600_000,
    );
    it("rechecks vault membership after model latency and rejects revoked in-flight authority", async () => {
      nativeMode = "REVOKE_DURING_GENERATION";
      try {
        const response = await post("/v1/s2/writer-claims/generate-audit", 0, {
          packetId,
          packetHash,
          language: "en",
        });
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({
          code: "S2_WRITER_SCOPE_DENIED",
        });
      } finally {
        nativeMode = "GOOD";
        await db.pool.query(
          "update vault_memberships set enabled=true where user_id=$1 and vault_id=$2",
          [reviewers[0]!.id, vaultId],
        );
      }
    }, 45000);
    it("denies an in-flight abstention if vault access was revoked", async () => {
      nativeMode = "REVOKE_ACL_WITH_ABSTENTION";
      try {
        const response = await post("/v1/s2/writer-claims/generate-audit", 0, {
          packetId,
          packetHash,
          language: "en",
        });
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({
          code: "S2_WRITER_SCOPE_DENIED",
        });
      } finally {
        nativeMode = "GOOD";
        await db.pool.query(
          "update vault_memberships set enabled=true where user_id=$1 and vault_id=$2",
          [reviewers[0]!.id, vaultId],
        );
      }
    }, 45000);
    it("rechecks revocation and current vault authorization on subsequent HTTP audits", async () => {
      const approved = await db.pool.query<{ id: string }>(
        "select id from s2_reviewed_source_propositions where space_id=$1 and document_id=$2 and question_text=$3 and status='APPROVED' order by created_at desc limit 1",
        [spaceId, docId, writerStatement],
      );
      expect(approved.rows).toHaveLength(1);
      const revoked = await post(
        "/v1/s2/proposition-reviews/" + approved.rows[0]!.id + "/revoke",
        1,
      );
      expect(revoked.status).toBe(200);
      const replay = await post("/v1/s2/writer-claims/audit", 0, {
        packetId,
        packetHash,
        answerText: writerStatement,
        statements: [
          {
            text: writerStatement,
            startUtf16: 0,
            endUtf16: writerStatement.length,
            citationId: "SEC1",
          },
        ],
      });
      expect(replay.status).toBe(200);
      expect(await replay.json()).toMatchObject({
        status: "WITHHELD_WRITER_STATEMENT_REVIEW",
        productionAdmission: false,
      });
      await db.pool.query(
        "update vault_memberships set enabled=false where user_id=$1 and vault_id=$2",
        [reviewers[0]!.id, vaultId],
      );
      const denied = await post("/v1/s2/writer-claims/audit", 0, {
        packetId,
        packetHash,
        answerText: writerStatement,
        statements: [
          {
            text: writerStatement,
            startUtf16: 0,
            endUtf16: writerStatement.length,
            citationId: "SEC1",
          },
        ],
      });
      expect([401, 403]).toContain(denied.status);
    }, 45_000);
  },
);
