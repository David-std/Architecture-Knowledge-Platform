import { createHash } from "node:crypto";
import { reciprocalRankFusion, type RankedChannel } from "./rrf.js";
import type { S2AuthorizedOriginalInput } from "./s2-native-lexical-window.js";

/**
 * An opt-in, source-bound integration adapter for already-authorized windows.
 * This is NOT an authorization service or a claim verifier.
 *
 * Score/embedding/graph/late-interaction output is untrusted candidate input:
 * only original-byte-matched spans from the caller's current approved SOURCE
 * set may participate. The real ACL/revision/revoke gate must run upstream
 * and again at admission AFTER retrieval and model inference.
 */
export const S2_SOURCE_BOUND_FUSION_PROFILE =
  "s2-source-bound-candidate-fusion-shadow-v1" as const;

export type S2FusionChannel =
  | "LEXICAL"
  | "BM25"
  | "VECTOR"
  | "NEURAL_SPARSE"
  | "LATE_INTERACTION"
  | "GRAPH_TYPED";

export interface S2SourceBoundWindowProposal {
  readonly channel: S2FusionChannel;
  readonly rank: number;
  readonly scopeId: string;
  readonly documentId: string;
  readonly revision: string;
  readonly sourceSha256: string;
  readonly startUtf16: number;
  readonly endUtf16: number;
  readonly text: string;
  /** Explanatory only; never used to establish evidence or RRF scores. */
  readonly rawScore?: number;
}

export interface S2SourceBoundFusionInput {
  readonly scopeId: string;
  /** Already authorized and revision-current SOURCE bytes from the trusted host. */
  readonly authorizedOriginals: readonly S2AuthorizedOriginalInput[];
  readonly proposals: readonly S2SourceBoundWindowProposal[];
  /**
   * Optional frozen case SHA for deterministic compatibility with the historical
   * S2 source-window candidate tie breaker; never used as SOURCE authority.
   */
  readonly caseKeySha256?: string;
  /** Only LEXICAL is on by default; BM25/vector/graph lanes are opt-in. */
  readonly enabledChannels?: Partial<Record<S2FusionChannel, boolean>>;
  readonly topK?: number;
}

export interface S2SourceBoundFusedCandidate {
  readonly profile: typeof S2_SOURCE_BOUND_FUSION_PROFILE;
  readonly candidateId: string;
  readonly scopeId: string;
  readonly documentId: string;
  readonly revision: string;
  readonly sourceSha256: string;
  readonly startUtf16: number;
  readonly endUtf16: number;
  /** Exact original-byte literal; never a graph summary or translated quote. */
  readonly text: string;
  readonly rank: number;
  readonly rrfScore: number;
  readonly channels: readonly S2FusionChannel[];
  readonly evidenceAdmitted: false;
  readonly sourceAuthorizationRecheckedAfterRetrieval: false;
}

const CHANNELS: readonly S2FusionChannel[] = [
  "LEXICAL",
  "BM25",
  "VECTOR",
  "NEURAL_SPARSE",
  "LATE_INTERACTION",
  "GRAPH_TYPED",
];
const HASH = /^[a-f0-9]{64}$/u;
function fail(code: string): never {
  throw new Error(code);
}
function sha(text: string) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}
function boundary(text: string, offset: number): boolean {
  return (
    offset === 0 ||
    offset === text.length ||
    !(
      offset > 0 &&
      offset < text.length &&
      text.charCodeAt(offset - 1) >= 0xd800 &&
      text.charCodeAt(offset - 1) <= 0xdbff &&
      text.charCodeAt(offset) >= 0xdc00 &&
      text.charCodeAt(offset) <= 0xdfff
    )
  );
}
function key(
  p: S2SourceBoundWindowProposal,
  caseKeySha256?: string,
  originalText?: string,
): string {
  const identity = JSON.stringify([
    p.scopeId,
    p.documentId,
    p.revision,
    p.sourceSha256,
    p.startUtf16,
    p.endUtf16,
  ]);
  if (caseKeySha256 === undefined) return identity;
  if (originalText === undefined)
    fail("S2_FUSION_SOURCE_NOT_AVAILABLE_FOR_TIE");
  // Preserve G1's deterministic candidate SHA tie ordering. UTF-16 offsets
  // cannot be used directly for this historical codepoint-indexed identity.
  const startCodepoints = Array.from(
    originalText.slice(0, p.startUtf16),
  ).length;
  const endCodepoints = startCodepoints + Array.from(p.text).length;
  const legacy = sha(
    [
      caseKeySha256,
      p.sourceSha256,
      startCodepoints,
      endCodepoints,
      sha(p.text),
    ].join(":"),
  );
  // Extra identity disambiguates equal bytes across vaults/doc revisions.
  return legacy + ":" + identity;
}

export function fuseS2SourceBoundCandidates(
  input: S2SourceBoundFusionInput,
): S2SourceBoundFusedCandidate[] {
  if (
    !input ||
    !input.scopeId?.trim() ||
    !Array.isArray(input.authorizedOriginals) ||
    !Array.isArray(input.proposals)
  ) {
    fail("S2_FUSION_INPUT_INVALID");
  }
  if (input.authorizedOriginals.length > 100 || input.proposals.length > 120) {
    fail("S2_FUSION_INPUT_LIMIT");
  }
  if (input.caseKeySha256 !== undefined && !HASH.test(input.caseKeySha256)) {
    fail("S2_FUSION_CASE_HASH_INVALID");
  }
  const topK = input.topK ?? 1;
  if (!Number.isSafeInteger(topK) || topK < 1 || topK > 4) {
    fail("S2_FUSION_TOPK_INVALID");
  }
  for (const [channel, enabled] of Object.entries(
    input.enabledChannels ?? {},
  )) {
    if (
      !CHANNELS.includes(channel as S2FusionChannel) ||
      typeof enabled !== "boolean"
    ) {
      fail("S2_FUSION_INVALID_CHANNEL_POLICY");
    }
  }
  const available = new Map<string, S2AuthorizedOriginalInput>();
  for (const original of input.authorizedOriginals) {
    if (
      !original ||
      original.scopeId !== input.scopeId ||
      !original.documentId?.trim() ||
      !original.revision?.trim() ||
      !HASH.test(original.sourceSha256) ||
      typeof original.originalText !== "string" ||
      original.originalText.length > 2_000_000 ||
      sha(original.originalText) !== original.sourceSha256
    ) {
      fail("S2_FUSION_SOURCE_CUSTODY_INVALID");
    }
    const sourceKey = JSON.stringify([
      original.scopeId,
      original.documentId,
      original.revision,
      original.sourceSha256,
    ]);
    if (available.has(sourceKey)) fail("S2_FUSION_DUPLICATE_SOURCE");
    available.set(sourceKey, original);
  }
  const selected: S2SourceBoundWindowProposal[] = [];
  for (const proposal of input.proposals as readonly S2SourceBoundWindowProposal[]) {
    if (
      !proposal ||
      !CHANNELS.includes(proposal.channel) ||
      !Number.isSafeInteger(proposal.rank) ||
      proposal.rank < 1 ||
      proposal.rank > 120 ||
      !Number.isSafeInteger(proposal.startUtf16) ||
      !Number.isSafeInteger(proposal.endUtf16) ||
      proposal.startUtf16 < 0 ||
      proposal.endUtf16 <= proposal.startUtf16 ||
      !HASH.test(proposal.sourceSha256) ||
      typeof proposal.text !== "string" ||
      (proposal.rawScore !== undefined && !Number.isFinite(proposal.rawScore))
    ) {
      fail("S2_FUSION_PROPOSAL_INVALID");
    }
    // A disabled external channel does not contribute, even when present.
    const enabled =
      input.enabledChannels?.[proposal.channel] ??
      proposal.channel === "LEXICAL";
    if (!enabled) continue;
    if (proposal.scopeId !== input.scopeId) fail("S2_FUSION_SCOPE_MISMATCH");
    const original = available.get(
      JSON.stringify([
        proposal.scopeId,
        proposal.documentId,
        proposal.revision,
        proposal.sourceSha256,
      ]),
    );
    if (!original) fail("S2_FUSION_SOURCE_REVISION_NOT_AUTHORIZED");
    if (
      proposal.endUtf16 > original.originalText.length ||
      !boundary(original.originalText, proposal.startUtf16) ||
      !boundary(original.originalText, proposal.endUtf16) ||
      proposal.text !==
        original.originalText.slice(proposal.startUtf16, proposal.endUtf16)
    ) {
      fail("S2_FUSION_ORIGINAL_SPAN_MISMATCH");
    }
    selected.push(proposal);
  }
  const proposalKey = (p: S2SourceBoundWindowProposal): string => {
    const original = available.get(
      JSON.stringify([p.scopeId, p.documentId, p.revision, p.sourceSha256]),
    );
    if (!original) fail("S2_FUSION_SOURCE_REVISION_NOT_AUTHORIZED");
    return key(p, input.caseKeySha256, original.originalText);
  };
  const channels: RankedChannel[] = [];
  for (const channel of CHANNELS) {
    const items = selected.filter((p) => p.channel === channel);
    if (!items.length) continue;
    if (items.length > 24) fail("S2_FUSION_CHANNEL_BUDGET_EXCEEDED");
    channels.push({
      channel,
      items: items.map((p) => ({
        id: proposalKey(p),
        rank: p.rank,
        channel,
        reason: "source-bound-original-window",
        candidateRevision: p.revision,
        ...(p.rawScore !== undefined ? { rawScore: p.rawScore } : {}),
      })),
    });
  }
  const fused = reciprocalRankFusion(channels, { k: 60 });
  const byKey = new Map(selected.map((p) => [proposalKey(p), p]));
  return fused.slice(0, topK).map((row, i) => {
    const p = byKey.get(row.id);
    if (!p) fail("S2_FUSION_ORIGINAL_NOT_FOUND");
    return {
      profile: S2_SOURCE_BOUND_FUSION_PROFILE,
      candidateId: row.id,
      scopeId: p.scopeId,
      documentId: p.documentId,
      revision: p.revision,
      sourceSha256: p.sourceSha256,
      startUtf16: p.startUtf16,
      endUtf16: p.endUtf16,
      text: p.text,
      rank: i + 1,
      rrfScore: row.score,
      channels: row.contributions.map((x) => x.channel as S2FusionChannel),
      evidenceAdmitted: false,
      sourceAuthorizationRecheckedAfterRetrieval: false,
    };
  });
}
