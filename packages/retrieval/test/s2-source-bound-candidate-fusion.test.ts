import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  fuseS2SourceBoundCandidates,
  S2_SOURCE_BOUND_FUSION_PROFILE,
  type S2SourceBoundFusionInput,
  type S2SourceBoundWindowProposal,
} from "../src/s2-source-bound-candidate-fusion.js";
const sha = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");
const body =
  "Fictional Orion Observatory stores sealed optical records in the north vault.";
const orig = {
  scopeId: "vault:alpha",
  documentId: "approved:Orion",
  revision: "v3",
  sourceSha256: sha(body),
  originalText: body,
};
const row = (
  channel: S2SourceBoundWindowProposal["channel"],
  override: Partial<S2SourceBoundWindowProposal> = {},
): S2SourceBoundWindowProposal => ({
  channel,
  rank: 1,
  scopeId: orig.scopeId,
  documentId: orig.documentId,
  revision: orig.revision,
  sourceSha256: orig.sourceSha256,
  startUtf16: 0,
  endUtf16: body.length,
  text: body,
  ...override,
});
const input = (
  proposals: readonly S2SourceBoundWindowProposal[],
  extra: Partial<S2SourceBoundFusionInput> = {},
): S2SourceBoundFusionInput => ({
  scopeId: orig.scopeId,
  authorizedOriginals: [orig],
  proposals,
  ...extra,
});

describe("S2 opt-in fusion: original SOURCE remains authoritative", () => {
  it("uses lexical alone by default, even when an external vector asks to participate", () => {
    const output = fuseS2SourceBoundCandidates(
      input([row("LEXICAL"), row("VECTOR", { rawScore: 100_000 })]),
    );
    expect(output).toHaveLength(1);
    expect(output[0]).toMatchObject({
      profile: S2_SOURCE_BOUND_FUSION_PROFILE,
      sourceSha256: orig.sourceSha256,
      revision: "v3",
      channels: ["LEXICAL"],
      evidenceAdmitted: false,
      sourceAuthorizationRecheckedAfterRetrieval: false,
    });
  });
  it("fuses only permitted lexical + vector ranks through existing RRF", () => {
    const result = fuseS2SourceBoundCandidates(
      input([row("LEXICAL"), row("VECTOR", { rawScore: -500 })], {
        enabledChannels: { VECTOR: true },
      }),
    );
    expect(result).toHaveLength(1);
    expect(result[0]!.channels).toEqual(["LEXICAL", "VECTOR"]);
    expect(result[0]!.rrfScore).toBeCloseTo(2 / 61, 10);
    expect(result[0]!.evidenceAdmitted).toBe(false);
  });
  it("supports an explicitly opted-in late-interaction or graph candidate", () => {
    const result = fuseS2SourceBoundCandidates(
      input(
        [
          row("LATE_INTERACTION", { rawScore: 20 }),
          row("GRAPH_TYPED", { rawScore: 1 }),
        ],
        { enabledChannels: { LATE_INTERACTION: true, GRAPH_TYPED: true } },
      ),
    );
    expect(result).toHaveLength(1);
    expect([...result[0]!.channels].sort()).toEqual([
      "GRAPH_TYPED",
      "LATE_INTERACTION",
    ]);
  });
  it("does not admit a candidate solely because its retrieval score is enormous", () => {
    const result = fuseS2SourceBoundCandidates(
      input(
        [row("LEXICAL", { rawScore: 0 }), row("VECTOR", { rawScore: 1e200 })],
        { enabledChannels: { VECTOR: true } },
      ),
    );
    expect(result[0]!.rrfScore).toBeCloseTo(2 / 61, 10);
    expect(result[0]!.evidenceAdmitted).toBe(false);
  });
  it("does not fuse cross-vault proposals when their channel is enabled", () => {
    expect(() =>
      fuseS2SourceBoundCandidates(
        input([row("VECTOR", { scopeId: "vault:other" })], {
          enabledChannels: { VECTOR: true },
        }),
      ),
    ).toThrow("S2_FUSION_SCOPE_MISMATCH");
  });
  it("fails closed if the original vanished or was revoked by upstream", () => {
    expect(() =>
      fuseS2SourceBoundCandidates(
        input([row("LEXICAL")], { authorizedOriginals: [] }),
      ),
    ).toThrow("S2_FUSION_SOURCE_REVISION_NOT_AUTHORIZED");
  });
  it("rejects stale revision and unknown document even when SHA matches", () => {
    expect(() =>
      fuseS2SourceBoundCandidates(
        input([row("VECTOR", { revision: "v2" })], {
          enabledChannels: { VECTOR: true },
        }),
      ),
    ).toThrow("S2_FUSION_SOURCE_REVISION_NOT_AUTHORIZED");
    expect(() =>
      fuseS2SourceBoundCandidates(
        input([row("VECTOR", { documentId: "unreviewed-other" })], {
          enabledChannels: { VECTOR: true },
        }),
      ),
    ).toThrow("S2_FUSION_SOURCE_REVISION_NOT_AUTHORIZED");
  });
  it("never fuses a graph summary as if it were literal original-source evidence", () => {
    expect(() =>
      fuseS2SourceBoundCandidates(
        input(
          [
            row("GRAPH_TYPED", {
              text: "Orion stores records in an eastern vault.",
            }),
          ],
          { enabledChannels: { GRAPH_TYPED: true } },
        ),
      ),
    ).toThrow("S2_FUSION_ORIGINAL_SPAN_MISMATCH");
  });
  it("rejects UTF-16 spans outside the original or splitting a surrogate", () => {
    expect(() =>
      fuseS2SourceBoundCandidates(
        input([row("LEXICAL", { endUtf16: body.length + 5 })]),
      ),
    ).toThrow("S2_FUSION_ORIGINAL_SPAN_MISMATCH");
    const unicode = "🛰️ Observatorio Orion mantiene registros.";
    const b = { ...orig, originalText: unicode, sourceSha256: sha(unicode) };
    expect(() =>
      fuseS2SourceBoundCandidates(
        input(
          [
            row("LEXICAL", {
              sourceSha256: b.sourceSha256,
              startUtf16: 1,
              endUtf16: unicode.length,
              text: unicode.slice(1),
            }),
          ],
          { authorizedOriginals: [b] },
        ),
      ),
    ).toThrow("S2_FUSION_ORIGINAL_SPAN_MISMATCH");
  });
  it("rejects an original whose bytes changed without updated custody", () => {
    expect(() =>
      fuseS2SourceBoundCandidates(
        input([row("LEXICAL")], {
          authorizedOriginals: [{ ...orig, originalText: body + " mutated" }],
        }),
      ),
    ).toThrow("S2_FUSION_SOURCE_CUSTODY_INVALID");
  });
  it("rejects untrusted or unbounded channel policy / budget", () => {
    expect(() =>
      fuseS2SourceBoundCandidates(
        input([row("LEXICAL")], {
          enabledChannels: { VECTOR: "true" as unknown as boolean },
        }),
      ),
    ).toThrow("S2_FUSION_INVALID_CHANNEL_POLICY");
    expect(() =>
      fuseS2SourceBoundCandidates(
        input([row("LEXICAL")], {
          topK: 99,
        }),
      ),
    ).toThrow("S2_FUSION_TOPK_INVALID");
  });
  it("caps per-channel proposals before searching hundreds of duplicates", () => {
    const rows = Array.from({ length: 25 }, (_, i) =>
      row("LEXICAL", { rank: i + 1 }),
    );
    expect(() => fuseS2SourceBoundCandidates(input(rows))).toThrow(
      "S2_FUSION_CHANNEL_BUDGET_EXCEEDED",
    );
  });
  it("preserves exact original text without changing punctuation or accents", () => {
    const unicode = "El observatorio Ñandú conserva registros útiles.";
    const b = { ...orig, originalText: unicode, sourceSha256: sha(unicode) };
    const selected = fuseS2SourceBoundCandidates(
      input(
        [
          row("LEXICAL", {
            sourceSha256: b.sourceSha256,
            text: unicode,
            endUtf16: unicode.length,
          }),
        ],
        { authorizedOriginals: [b] },
      ),
    );
    expect(selected[0]!.text).toBe(unicode);
  });
  it("supports a separately ranked native BM25 channel without making it mandatory", () => {
    const out = fuseS2SourceBoundCandidates(
      input([row("LEXICAL"), row("BM25"), row("VECTOR")], {
        enabledChannels: { BM25: true, VECTOR: true },
      }),
    );
    expect(out[0]!.rrfScore).toBeCloseTo(3 / 61, 10);
    expect([...out[0]!.channels].sort()).toEqual(["BM25", "LEXICAL", "VECTOR"]);
    expect(out[0]!.evidenceAdmitted).toBe(false);
  });
  it("reproduces a case-bound deterministic historical hash without treating it as source proof", () => {
    const out = fuseS2SourceBoundCandidates(
      input([row("LEXICAL")], {
        caseKeySha256: sha("synthetic-case"),
      }),
    );
    expect(out[0]!.candidateId).toMatch(/^[a-f0-9]{64}:\[/u);
    expect(out[0]!.evidenceAdmitted).toBe(false);
    expect(() =>
      fuseS2SourceBoundCandidates(
        input([row("LEXICAL")], {
          caseKeySha256: "forged",
        }),
      ),
    ).toThrow("S2_FUSION_CASE_HASH_INVALID");
  });
  it("never merges revisions of identical source bytes merely because the case hash matches", () => {
    const other = { ...orig, revision: "v4" };
    const result = fuseS2SourceBoundCandidates(
      input([row("LEXICAL"), row("LEXICAL", { revision: "v4" })], {
        authorizedOriginals: [orig, other],
        caseKeySha256: sha("synthetic-case"),
        topK: 2,
      }),
    );
    expect(result).toHaveLength(2);
    expect(result[0]!.candidateId).not.toBe(result[1]!.candidateId);
    expect(result.map((x) => x.revision).sort()).toEqual(["v3", "v4"]);
  });
  it("produces stable results across reordered source-scored inputs", () => {
    const first = fuseS2SourceBoundCandidates(
      input([row("LEXICAL"), row("VECTOR", { rawScore: 3 })], {
        enabledChannels: { VECTOR: true },
      }),
    );
    const second = fuseS2SourceBoundCandidates(
      input([row("VECTOR", { rawScore: 3 }), row("LEXICAL")], {
        enabledChannels: { VECTOR: true },
      }),
    );
    expect(first).toEqual(second);
  });
});
