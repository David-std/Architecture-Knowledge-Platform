import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  ContextPacket,
  ContextRequest,
  type SourcePassageCandidate,
  type SourcePassageReference,
} from "@akp/contracts";
import type { ObjectStore } from "@akp/object-store";
import type { Postgres } from "@akp/postgres";
import type { QueryConditionedEvidenceVerifier } from "@akp/retrieval";
import {
  freezeS2AtomicNativeWriter,
  observeS2AtomicNativeWriter,
  type WriterProbeInput,
  type FrozenOriginalReference,
} from "@akp/evaluation";
import { actorOf, hasSpaceAccess, requirePermission } from "../auth.js";
import type { S2AtomicWriterProvider } from "../s2-local-atomic-provider.js";
import { readAndVerifyRawEvidence } from "./audit-export.js";
import { sourceDiscoveryStillReadable } from "../source-passage-candidates.js";
import {
  locateOriginalSourceSpan,
  locateOriginalSourceSpanFromAnchors,
  expandOriginalSourceWindow,
  proposeQuestionFocusedOriginalWindow,
  type OriginalSourceSpan,
} from "../original-source-span.js";
import { observeSourcePassageEvidence } from "../source-reader-observations.js";
import type {
  S2PrivateShadowReviewSample,
  S2PrivateShadowReviewSink,
} from "./s2-native-writer.js";

const digest = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");
const Request = z
  .object({
    packetId: z.string().uuid(),
    packetHash: z.string().regex(/^[a-f0-9]{64}$/u),
    language: z.enum(["en", "es"]),
  })
  .strict();
const MAX_BYTES = 2_000_000;
const allowedMedia = new Set([
  "text/plain",
  "text/markdown",
  "text/x-markdown",
]);

interface PassageRow {
  source_id: string;
  source_sha256: string;
  source_object_key: string;
  source_byte_size: string;
  source_media_type: string | null;
  source_artifact_id: string;
  vault_id: string;
  source_markdown_hash: string;
  unit_key: string;
  unit_type: string;
  heading_path: string[];
  body: string;
  body_sha256: string;
  source_span_sha256: string;
}

async function originalBoundSourcePassage(
  db: Postgres,
  store: ObjectStore,
  spaceId: string,
  ref: SourcePassageReference,
): Promise<{
  candidate: SourcePassageCandidate;
  original: FrozenOriginalReference;
  originSpan: OriginalSourceSpan;
}> {
  const result = await db.pool.query<PassageRow>(
    `select s.id source_id,s.sha256 source_sha256,
            s.object_key source_object_key,s.byte_size::text source_byte_size,
            s.media_type source_media_type,
            a.id source_artifact_id,a.source_markdown_hash,
            s.vault_id,u.unit_key,u.unit_type,u.heading_path,
            u.body,u.body_sha256,u.source_span_sha256
       from source_projection_units u
       join sources s on s.id=u.source_id
       join vaults v on v.id=s.vault_id and v.space_id=s.space_id
       join source_artifacts a on a.id=u.source_artifact_id
      where s.space_id=$1 and s.vault_id=$2 and s.id=$3
        and s.sha256=$4 and s.status='ACTIVE' and v.enabled
        and a.id=$5 and a.source_id=s.id and a.kind='document-artifact'
        and a.source_hash=s.sha256 and a.source_markdown_hash=$6
        and a.id=(select current.id from source_artifacts current
                  where current.source_id=s.id and current.kind='document-artifact'
                  order by current.created_at desc,current.id desc limit 1)
        and u.source_id=s.id and u.unit_key=$7
        and u.source_sha256=s.sha256 and u.markdown_sha256=a.source_markdown_hash
        and u.body_sha256=$8 and u.source_span_sha256=$9
      limit 1`,
    [
      spaceId,
      ref.vaultId,
      ref.sourceId,
      ref.sourceSha256,
      ref.sourceArtifactId,
      ref.markdownSha256,
      ref.unitKey,
      ref.bodySha256,
      ref.originalSpanSha256,
    ],
  );
  const row = result.rows[0];
  if (
    !row ||
    row.source_id !== ref.sourceId ||
    row.source_artifact_id !== ref.sourceArtifactId ||
    row.vault_id !== ref.vaultId ||
    digest(row.body) !== ref.bodySha256
  ) {
    throw new Error("SOURCE_ORIGINAL_CUSTODY_INVALID");
  }
  const byteSize = Number(row.source_byte_size);
  if (
    !Number.isSafeInteger(byteSize) ||
    byteSize < 1 ||
    byteSize > MAX_BYTES ||
    !(
      allowedMedia.has(
        (row.source_media_type ?? "").split(";")[0]!.trim().toLowerCase(),
      ) ||
      ((row.source_media_type ?? "").split(";")[0]!.trim().toLowerCase() ===
        "text/html" &&
        process.env.AKP_S2_SOURCE_HTML_ORIGINAL_ENABLED === "true")
    )
  ) {
    throw new Error("SOURCE_ORIGINAL_MEDIA_UNSUPPORTED");
  }
  const rawRef = await store.exists(ref.sourceSha256);
  if (!rawRef) throw new Error("SOURCE_ORIGINAL_MISSING");
  const raw = await readAndVerifyRawEvidence(
    store,
    rawRef,
    {
      sha256: ref.sourceSha256,
      byteSize,
      objectKey: row.source_object_key,
    },
    MAX_BYTES,
  );
  const rawText = new TextDecoder("utf-8", { fatal: true }).decode(raw.bytes);
  const originSpan =
    locateOriginalSourceSpan(rawText, row.body) ??
    (process.env.AKP_S2_SOURCE_ANCHOR_BRIDGE_ENABLED === "true"
      ? locateOriginalSourceSpanFromAnchors(rawText, row.body)
      : null);
  if (!originSpan) throw new Error("SOURCE_ORIGINAL_ORIGIN_NOT_VERIFIED");
  return {
    originSpan,
    candidate: {
      kind: "SOURCE_PASSAGE",
      candidateOnly: true,
      canonicalKnowledge: false,
      trustTier: "MACHINE_EXTRACTED",
      sourceId: ref.sourceId,
      sourceArtifactId: ref.sourceArtifactId,
      vaultId: ref.vaultId,
      sourceSha256: ref.sourceSha256,
      markdownSha256: ref.markdownSha256,
      unitKey: ref.unitKey,
      unitType: row.unit_type,
      headingPath: row.heading_path,
      structuralOrder: 0,
      body: row.body,
      bodySha256: ref.bodySha256,
      originalSpanSha256: ref.originalSpanSha256,
      locator: ref.locator,
      lexicalScore: 0,
    },
    original: {
      documentKeySha256: digest(
        [
          ref.vaultId,
          ref.sourceId,
          ref.sourceArtifactId,
          ref.unitKey,
          ref.bodySha256,
        ].join(":"),
      ),
      fileSha256: ref.sourceSha256,
      fileBytes: raw.bytes,
      bodyStartUtf16: 0,
      bodyEndUtf16: rawText.length,
    },
  };
}

/**
 * Evaluation-only: immutable SOURCE discovery -> raw original -> atomic
 * native Writer -> individual Reader observations. No model-created claim
 * is admitted as governed truth; no raw source or answer is returned by HTTP.
 */
export function registerS2SourceDiscoveryWriterRoutes(
  app: FastifyInstance,
  db: Postgres,
  store: ObjectStore,
  provider: S2AtomicWriterProvider,
  verifier?: QueryConditionedEvidenceVerifier,
  privateReviewSink?: S2PrivateShadowReviewSink,
): void {
  const privateReviewCaptureEnabled =
    process.env.AKP_S2_SOURCE_PRIVATE_REVIEW_CAPTURE_ENABLED === "true";
  if (privateReviewCaptureEnabled && !privateReviewSink)
    throw new Error("S2_SOURCE_PRIVATE_REVIEW_SINK_REQUIRED");
  app.post(
    "/v1/s2/source-discovery/generate-audit",
    {
      preHandler: requirePermission("eval:run"),
    },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const input = Request.safeParse(request.body);
      if (!input.success)
        return reply
          .code(400)
          .send({ code: "S2_SOURCE_SHADOW_REQUEST_INVALID" });
      const principal = actorOf(request);
      if (!principal || principal.principalKind !== "HUMAN")
        return reply
          .code(403)
          .send({ code: "S2_SOURCE_HUMAN_EVALUATOR_REQUIRED" });
      const rows = await db.pool.query<{
        id: string;
        actor_id: string;
        packet_hash: string;
        space_id: string;
        packet: unknown;
        request: unknown;
      }>(
        `select id,actor_id,packet_hash,space_id,packet,request
         from context_packets
        where id=$1 and actor_id=$2 and packet_hash=$3
          and (expires_at is null or expires_at>now())
        limit 1`,
        [input.data.packetId, principal.id, input.data.packetHash],
      );
      const stored = rows.rows[0];
      if (!stored)
        return reply.code(404).send({ code: "S2_SOURCE_PACKET_NOT_FOUND" });
      const parsedPacket = ContextPacket.safeParse(stored.packet);
      const parsedRequest = ContextRequest.safeParse(stored.request);
      if (!parsedPacket.success || !parsedRequest.success)
        return reply.code(409).send({ code: "S2_SOURCE_PACKET_INVALID" });
      const packet = parsedPacket.data;
      const discovery = packet.sourceDiscovery;
      if (
        packet.packetHash !== input.data.packetHash ||
        packet.packetId !== stored.id ||
        packet.scope.spaceId !== stored.space_id ||
        packet.query !== parsedRequest.data.query ||
        !parsedRequest.data.includeSourceCandidates ||
        packet.mode !== "SOURCE_BACKED" ||
        !discovery ||
        discovery.status !== "SEARCHED" ||
        !discovery.candidateOnly ||
        discovery.references.length < 1 ||
        discovery.references.length > 4 ||
        !hasSpaceAccess(principal, stored.space_id, "eval:run") ||
        !hasSpaceAccess(principal, stored.space_id, "source:read") ||
        discovery.references.some(
          (ref) => !packet.scope.vaultIds.includes(ref.vaultId),
        )
      )
        return reply.code(403).send({ code: "S2_SOURCE_SCOPE_DENIED" });
      if (
        !(await sourceDiscoveryStillReadable(
          db,
          principal,
          stored.space_id,
          packet.query,
          discovery,
        ))
      )
        return reply
          .code(409)
          .send({ code: "S2_SOURCE_CURRENT_CUSTODY_FAILED" });
      const verified: Awaited<ReturnType<typeof originalBoundSourcePassage>>[] =
        [];
      const verifiedRefs: typeof discovery.references = [];
      let unmappableSourceReferences = 0;
      for (const ref of discovery.references) {
        try {
          const original = await originalBoundSourcePassage(
            db,
            store,
            stored.space_id,
            ref,
          );
          verified.push(original);
          verifiedRefs.push(ref);
        } catch (error) {
          // A nonliteral converted RST/HTML fragment is not evidence. Ignore
          // only that individual unanchored fragment. A missing, corrupted,
          // changed or unauthorized original still withholds the whole run.
          if (
            error instanceof Error &&
            error.message === "SOURCE_ORIGINAL_ORIGIN_NOT_VERIFIED"
          ) {
            unmappableSourceReferences++;
            continue;
          }
          return {
            status: "WITHHELD_LITERAL_ORIGINAL_CUSTODY",
            modelInvoked: false,
            productionAdmission: false,
            releaseGateAccepted: false,
          };
        }
      }
      if (!verified.length)
        return {
          status: "WITHHELD_LITERAL_ORIGINAL_CUSTODY",
          modelInvoked: false,
          productionAdmission: false,
          releaseGateAccepted: false,
        };
      const originals = verified.map((entry) => entry.original);
      // Reuse the same raw original verified during custody checks. When
      // enabled for evaluation, a bounded neighboring window captures facts
      // crossing projected unit boundaries without inventing SOURCE text.
      const sourceWindowEnabled =
        process.env.AKP_S2_SOURCE_ORIGINAL_WINDOW_ENABLED === "true";
      const passages: WriterProbeInput["passages"] = verified.map(
        (entry, i) => {
          const original = entry.original;
          const window = sourceWindowEnabled
            ? expandOriginalSourceWindow(
                new TextDecoder("utf-8", { fatal: true }).decode(
                  original.fileBytes,
                ),
                entry.originSpan,
              )
            : null;
          const span = window ?? entry.originSpan;
          return {
            id: "SECTION" + (i + 1),
            text: span.text,
            original: {
              documentKeySha256: original.documentKeySha256,
              fileSha256: original.fileSha256,
              startUtf16: span.startUtf16,
              endUtf16: span.endUtf16,
            },
          };
        },
      );
      // Additional query-selected original context is explicitly evaluation-only.
      // It can add at most one SECTION and never changes/discards the four
      // original-bound discovery sections or their citation identities.
      const passageBindings = verified.map((_, i) => i);
      let queryWindowAdded = false;
      let queryWindowBudgetFallback = false;
      if (process.env.AKP_S2_SOURCE_QUERY_WINDOW_EVAL_ENABLED === "true") {
        for (const [i, entry] of verified.entries()) {
          const base = passages[i]!.original!;
          const originalText = new TextDecoder("utf-8", { fatal: true }).decode(
            entry.original.fileBytes,
          );
          const candidate = proposeQuestionFocusedOriginalWindow(
            originalText,
            packet.query,
            [
              {
                startUtf16: base.startUtf16,
                endUtf16: base.endUtf16,
                text: passages[i]!.text,
                matchingMode: "ORIGINAL_WINDOW",
              },
            ],
          );
          if (!candidate) continue;
          passages.push({
            id: "SECTION" + (passages.length + 1),
            text: candidate.text,
            original: {
              documentKeySha256: entry.original.documentKeySha256,
              fileSha256: entry.original.fileSha256,
              startUtf16: candidate.startUtf16,
              endUtf16: candidate.endUtf16,
            },
          });
          passageBindings.push(i);
          queryWindowAdded = true;
          break;
        }
      }
      const testCase: WriterProbeInput = {
        caseKeySha256: digest(input.data.language + "\0" + packet.query),
        caseManifestSha256: digest(
          JSON.stringify([packet.packetId, packet.packetHash]),
        ),
        sourceManifestSha256: digest(
          JSON.stringify(passages.map((p) => p.original)),
        ),
        executedCommitSha: provider.codeCommitSha,
        sourceFamilySha256: digest(
          JSON.stringify(
            discovery.references.map((r) => [
              r.sourceSha256,
              r.sourceArtifactId,
              r.unitKey,
            ]),
          ),
        ),
        language: input.data.language,
        question: packet.query,
        model: provider.model,
        modelDigestSha256: provider.modelDigestSha256,
        systemPrompt:
          "Only literal SOURCE passages are relevant. Answer the exact question, " +
          "with atomic citations and no invented claims. If missing information, abstain.",
        temperature: 0,
        seed: 62028,
        maxTokens: 384,
        passages,
      };
      let frozen: ReturnType<typeof freezeS2AtomicNativeWriter>;
      try {
        frozen = freezeS2AtomicNativeWriter({
          case: testCase,
          originals,
          contextTokens: 8192,
          maxOutputTokens: 384,
          disableThinking: true,
          ...(process.env.AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED === "true"
            ? { answerContract: "CANONICAL_CLAIMS" as const }
            : {}),
        });
      } catch {
        // Extra evidence must not turn a baseline-valid request into a hold.
        // Re-freeze only the original unchanged passages; never truncate them.
        if (queryWindowAdded) {
          passages.pop();
          passageBindings.pop();
          queryWindowAdded = false;
          queryWindowBudgetFallback = true;
          testCase.sourceManifestSha256 = digest(
            JSON.stringify(passages.map((p) => p.original)),
          );
          try {
            frozen = freezeS2AtomicNativeWriter({
              case: testCase,
              originals,
              contextTokens: 8192,
              maxOutputTokens: 384,
              disableThinking: true,
              ...(process.env.AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED === "true"
                ? { answerContract: "CANONICAL_CLAIMS" as const }
                : {}),
            });
          } catch {
            return {
              status: "WITHHELD_SOURCE_CONTEXT_BUDGET",
              modelInvoked: false,
              productionAdmission: false,
              releaseGateAccepted: false,
            };
          }
        } else {
          return {
            status: "WITHHELD_SOURCE_CONTEXT_BUDGET",
            modelInvoked: false,
            productionAdmission: false,
            releaseGateAccepted: false,
          };
        }
      }
      const started = performance.now();
      let responseBytes: Uint8Array;
      try {
        responseBytes = await provider.generate(frozen.requestBytes);
      } catch {
        return reply.code(503).send({
          code: "S2_SOURCE_WRITER_UNAVAILABLE",
          modelInvoked: true,
          productionAdmission: false,
          releaseGateAccepted: false,
        });
      }
      const providerMs = Math.round((performance.now() - started) * 100) / 100;
      const expectedInput = input.data;
      const expectedPrincipal = principal;
      const expectedSpaceId = stored.space_id;
      const expectedDiscovery = discovery;
      async function sourceStillCurrentAfterInference(): Promise<boolean> {
        const fresh = await db.pool.query<{
          packet_hash: string;
          packet: unknown;
        }>(
          `select packet_hash,packet from context_packets
        where id=$1 and actor_id=$2 and packet_hash=$3
          and (expires_at is null or expires_at>now())
        limit 1`,
          [
            expectedInput.packetId,
            expectedPrincipal.id,
            expectedInput.packetHash,
          ],
        );
        const freshPacket = ContextPacket.safeParse(fresh.rows[0]?.packet);
        if (
          !freshPacket.success ||
          fresh.rows[0]?.packet_hash !== expectedInput.packetHash ||
          JSON.stringify(freshPacket.data) !== JSON.stringify(packet) ||
          !(await sourceDiscoveryStillReadable(
            db,
            expectedPrincipal,
            expectedSpaceId,
            packet.query,
            expectedDiscovery,
          ))
        )
          return false;
        // Re-read original bytes after model inference. A DB-only check would
        // miss an object removed or corrupted during Writer execution.
        try {
          for (const [i, ref] of verifiedRefs.entries()) {
            const second = await originalBoundSourcePassage(
              db,
              store,
              expectedSpaceId,
              ref,
            );
            const first = verified[i];
            if (
              !first ||
              second.original.fileSha256 !== first.original.fileSha256 ||
              second.original.documentKeySha256 !==
                first.original.documentKeySha256 ||
              second.candidate.bodySha256 !== first.candidate.bodySha256 ||
              second.originSpan.startUtf16 !== first.originSpan.startUtf16 ||
              second.originSpan.endUtf16 !== first.originSpan.endUtf16 ||
              second.originSpan.text !== first.originSpan.text
            )
              throw new Error("SOURCE_CHANGED");
          }
        } catch {
          return false;
        }
        return true;
      }
      if (!(await sourceStillCurrentAfterInference()))
        return reply.code(409).send({ code: "S2_SOURCE_CHANGED_AFTER_WRITER" });
      let observed: ReturnType<typeof observeS2AtomicNativeWriter>;
      try {
        observed = observeS2AtomicNativeWriter(
          frozen.freeze,
          frozen.requestBytes,
          responseBytes,
        );
      } catch {
        return {
          status: "WITHHELD_SOURCE_WRITER_CUSTODY",
          modelInvoked: true,
          productionAdmission: false,
          releaseGateAccepted: false,
        };
      }
      if (observed.status !== "STRUCTURALLY_VALID")
        return {
          status: "WITHHELD_SOURCE_WRITER_OUTPUT",
          modelInvoked: true,
          reason: observed.reason,
          // Static diagnostic code only: no generated text or source bytes.
          rejectionDetail: observed.rejectionDetail,
          queryOriginalWindowAdded: queryWindowAdded,
          queryOriginalWindowBudgetFallback: queryWindowBudgetFallback,
          requestSha256: observed.requestSha256,
          responseSha256: observed.responseSha256,
          productionAdmission: false,
          releaseGateAccepted: false,
        };
      const passageCandidates = passageBindings.map(
        (index) => verified[index]!.candidate,
      );
      const readerWindows = passageBindings.map((index, i) => ({
        sourceArtifactId: verified[index]!.candidate.sourceArtifactId,
        unitKey: verified[index]!.candidate.unitKey,
        sourceSha256: verified[index]!.original.fileSha256,
        originalUtf8Bytes: verified[index]!.original.fileBytes,
        startUtf16: passages[i]!.original!.startUtf16,
        endUtf16: passages[i]!.original!.endUtf16,
      }));
      // A claim can be faithful to a source while the generated answer
      // does not address the original question. Audit BOTH independently.
      const questionEvidence = await observeSourcePassageEvidence(
        packet.query,
        passageCandidates,
        verifier,
        readerWindows,
      );
      const questionSupportCount = questionEvidence.filter(
        (item) => item.status === "READER_PROPOSED_SUPPORT",
      ).length;
      const questionContradictionCount = questionEvidence.filter(
        (item) => item.status === "READER_PROPOSED_CONTRADICTION",
      ).length;
      const claimObservations = [];
      for (const statement of observed.statements) {
        const i = Number(statement.citationId.replace("SECTION", "")) - 1;
        const bound = Number.isSafeInteger(i)
          ? verified[passageBindings[i]!]
          : undefined;
        if (!bound)
          return {
            status: "WITHHELD_UNBOUND_SOURCE_CITATION",
            modelInvoked: true,
            productionAdmission: false,
            releaseGateAccepted: false,
          };
        const check = (
          await observeSourcePassageEvidence(
            statement.text,
            [bound.candidate],
            verifier,
            [readerWindows[i]!],
          )
        )[0];
        claimObservations.push({
          claimSha256: digest(statement.text),
          originalSourceSha256: bound.candidate.sourceSha256,
          citationSha256: digest(
            statement.citationId +
              ":" +
              bound.candidate.sourceArtifactId +
              ":" +
              bound.candidate.unitKey,
          ),
          ...(check?.evidenceFrame
            ? { evidenceFrame: check.evidenceFrame }
            : {}),
          status: check?.status ?? "INSUFFICIENT",
          reasonCode: check?.reasonCode ?? "READER_INSUFFICIENT",
          admitted: false,
        });
      }
      if (verifier && !(await sourceStillCurrentAfterInference()))
        return reply.code(409).send({ code: "S2_SOURCE_CHANGED_AFTER_READER" });
      // Reuse the governed Writer's existing PRIVATE reviewer sample contract
      // rather than exposing untrusted answer prose over HTTP or promoting it.
      // Capture is permitted only after current ACL, packet and raw-object
      // custody have been checked again after model inference.
      if (privateReviewCaptureEnabled && privateReviewSink) {
        try {
          const sample: S2PrivateShadowReviewSample = {
            schemaVersion: "akp.s2.private-shadow-review-sample.v1",
            caseSha256: testCase.caseKeySha256,
            packetSha256: digest(packet.packetHash),
            language: input.data.language,
            question: packet.query,
            passages: passages.map((passage, index) => ({
              citationId: passage.id,
              sourceText: passage.text,
              originalSourceSha256:
                originals[passageBindings[index]!]!.fileSha256,
              originalSourceText: new TextDecoder("utf-8", {
                fatal: true,
              }).decode(originals[passageBindings[index]!]!.fileBytes),
              startUtf16: passage.original!.startUtf16,
              endUtf16: passage.original!.endUtf16,
            })),
            writer: {
              answerText: observed.answerText ?? "",
              abstained: observed.abstained === true,
              statements: observed.statements.map((statement) => ({
                text: statement.text,
                citationId: statement.citationId,
              })),
              requestSha256: observed.requestSha256,
              responseSha256: observed.responseSha256,
              modelDigestSha256: provider.modelDigestSha256,
              providerMs,
            },
            review: {
              sourceAnswerability: null,
              claimFaithfulness: null,
              abstentionJustified: null,
              independentReviewerIdentityVerified: false,
              semanticGoldVerified: false,
              releaseGateAccepted: false,
            },
          };
          await privateReviewSink(sample);
        } catch {
          return {
            status: "WITHHELD_PRIVATE_REVIEW_CAPTURE_FAILED",
            modelInvoked: true,
            productionAdmission: false,
            releaseGateAccepted: false,
          };
        }
      }
      return {
        status: observed.abstained
          ? "SOURCE_WRITER_ABSTAINED"
          : "SOURCE_WRITER_CLAIM_REVIEW_REQUIRED",
        modelInvoked: true,
        evaluationOnly: true,
        requestSha256: observed.requestSha256,
        responseSha256: observed.responseSha256,
        answerSha256: observed.answerText ? digest(observed.answerText) : null,
        modelDigestSha256: provider.modelDigestSha256,
        providerMs,
        promptTokens: observed.promptTokens,
        completionTokens: observed.completionTokens,
        claimCount: claimObservations.length,
        sourcePassageCount: passages.length,
        verifiedSourceReferenceCount: verified.length,
        queryOriginalWindowAdded: queryWindowAdded,
        queryOriginalWindowBudgetFallback: queryWindowBudgetFallback,
        expandedOriginalWindowCount: sourceWindowEnabled
          ? passages
              .slice(0, verified.length)
              .filter(
                (passage, i) =>
                  passage.original?.startUtf16 !==
                    verified[i]?.originSpan.startUtf16 ||
                  passage.original?.endUtf16 !==
                    verified[i]?.originSpan.endUtf16,
              ).length
          : 0,
        unmappableSourceReferences,
        bridgedOriginalReferences: verified.filter(
          (entry) => entry.originSpan.matchingMode === "ORIGINAL_ANCHOR_BRIDGE",
        ).length,
        questionSupportCount,
        questionContradictionCount,
        questionReaderCheckedCount: questionEvidence.length,
        questionReaderObservations: questionEvidence,
        claimReaderSupportCount: claimObservations.filter(
          (item) => item.status === "READER_PROPOSED_SUPPORT",
        ).length,
        questionAndClaimsReaderProposed:
          questionSupportCount > 0 &&
          questionContradictionCount === 0 &&
          claimObservations.length > 0 &&
          claimObservations.every(
            (item) => item.status === "READER_PROPOSED_SUPPORT",
          ),
        claimObservations,
        rawOriginalBytesReverified: true,
        independentClaimAuthority: false,
        productionAdmission: false,
        releaseGateAccepted: false,
      };
    },
  );
}
