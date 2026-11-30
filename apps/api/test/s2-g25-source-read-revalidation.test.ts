import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SourcePassageReference as SourcePassageReferenceSchema,
  type SourcePassageReference,
} from "@akp/contracts";
import type { Postgres } from "@akp/postgres";
import type { Actor } from "../src/auth.js";
import { sourceDiscoveryStillReadable } from "../src/source-passage-candidates.js";
import {
  createS2G25LiveSourceRevalidator,
  type S2G25LiveSourceScope,
} from "../src/s2-g25-source-read-revalidation.js";

vi.mock("../src/source-passage-candidates.js", () => ({
  sourceDiscoveryStillReadable: vi.fn(),
}));
const sha = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");
const original = "Mira controls Orion. Vega orbits a station.";
const sourceId = "11111111-1111-4111-8111-111111111111";
const artifactId = "22222222-2222-4222-8222-222222222222";
const vaultId = "33333333-3333-4333-8333-333333333333";
const spaceId = "44444444-4444-4444-8444-444444444444";
const reference: SourcePassageReference = SourcePassageReferenceSchema.parse({
  kind: "SOURCE_PASSAGE",
  candidateOnly: true,
  canonicalKnowledge: false,
  sourceId,
  sourceArtifactId: artifactId,
  vaultId,
  sourceSha256: sha(original),
  markdownSha256: sha("converted"),
  unitKey: "source:1",
  bodySha256: sha("Mira controls Orion."),
  originalSpanSha256: sha("span"),
  locator: { startChar: 0, endChar: 20 },
});
const question = "Who controls Orion?";
const requestSha256 = sha("exact native Writer request");
const questionSha256 = sha(question);
const actor = {} as Actor;
const db = {} as Postgres;
const scope = (): S2G25LiveSourceScope => ({
  db,
  actor,
  spaceId,
  question,
  questionSha256,
  requestSha256,
  discovery: {
    candidateOnly: true,
    status: "SEARCHED",
    references: [reference],
  },
  sections: [
    { sectionId: "SECTION1", originalSha256: sha(original), reference },
  ],
  reReadCurrentRawSource: async () => ({
    sourceSha256: sha(original),
    originalUtf8: Buffer.from(original),
  }),
});
const identity = {
  sectionId: "SECTION1",
  originalSha256: sha(original),
  questionSha256,
  requestSha256,
};
describe("G25 SOURCE governance callback wrapper (mock SQL result, no production bypass)", () => {
  beforeEach(() => vi.mocked(sourceDiscoveryStillReadable).mockReset());
  it("reuses the existing live SOURCE/grants/revision revalidator before rereading original bytes", async () => {
    const order: string[] = [];
    vi.mocked(sourceDiscoveryStillReadable).mockImplementation(async () => {
      order.push("sql_scope");
      return true;
    });
    const check = createS2G25LiveSourceRevalidator({
      ...scope(),
      reReadCurrentRawSource: async () => {
        order.push("object_store");
        return {
          sourceSha256: sha(original),
          originalUtf8: Buffer.from(original),
        };
      },
    });
    expect(await check(identity)).toBe(true);
    expect(order).toEqual(["sql_scope", "object_store"]);
    expect(vi.mocked(sourceDiscoveryStillReadable)).toHaveBeenCalledWith(
      db,
      actor,
      spaceId,
      question,
      scope().discovery,
    );
  });
  it("rechecks grants on every invocation: revocation after inference denies", async () => {
    const auth = vi.mocked(sourceDiscoveryStillReadable);
    auth.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const check = createS2G25LiveSourceRevalidator(scope());
    expect(await check(identity)).toBe(true);
    expect(await check(identity)).toBe(false);
    expect(auth).toHaveBeenCalledTimes(2);
  });
  it("denied grants never invoke raw object-store reader", async () => {
    vi.mocked(sourceDiscoveryStillReadable).mockResolvedValue(false);
    const reRead = vi.fn(async () => ({
      sourceSha256: sha(original),
      originalUtf8: Buffer.from(original),
    }));
    const check = createS2G25LiveSourceRevalidator({
      ...scope(),
      reReadCurrentRawSource: reRead,
    });
    expect(await check(identity)).toBe(false);
    expect(reRead).not.toHaveBeenCalled();
  });
  it("rejects raw object corruption despite cached SHA value", async () => {
    vi.mocked(sourceDiscoveryStillReadable).mockResolvedValue(true);
    const check = createS2G25LiveSourceRevalidator({
      ...scope(),
      reReadCurrentRawSource: async () => ({
        sourceSha256: sha(original),
        originalUtf8: Buffer.from("tampered"),
      }),
    });
    expect(await check(identity)).toBe(false);
  });
  it("rejects stale source revision SHA at object reread", async () => {
    vi.mocked(sourceDiscoveryStillReadable).mockResolvedValue(true);
    const check = createS2G25LiveSourceRevalidator({
      ...scope(),
      reReadCurrentRawSource: async () => ({
        sourceSha256: sha("other revision"),
        originalUtf8: Buffer.from(original),
      }),
    });
    expect(await check(identity)).toBe(false);
  });
  it("rejects foreign original, section, question or Writer request without issuing any SQL", async () => {
    const check = createS2G25LiveSourceRevalidator(scope());
    for (const bad of [
      { ...identity, originalSha256: sha("forged") },
      { ...identity, sectionId: "SECTION9" },
      { ...identity, questionSha256: sha("foreign question") },
      { ...identity, requestSha256: sha("foreign request") },
    ])
      expect(await check(bad)).toBe(false);
    expect(sourceDiscoveryStillReadable).not.toHaveBeenCalled();
  });
  it("rejects a source reference not present in the authenticated discovery", () => {
    const forged = {
      ...reference,
      sourceArtifactId: "55555555-5555-4555-8555-555555555555",
    };
    expect(() =>
      createS2G25LiveSourceRevalidator({
        ...scope(),
        sections: [
          {
            sectionId: "SECTION1",
            originalSha256: sha(original),
            reference: forged,
          },
        ],
      }),
    ).toThrow("S2_G25_SECTION_OR_SOURCE_REFERENCE_INVALID");
  });
  it("rejects duplicated SECTION IDs and missing SOURCE discovery", () => {
    const s = scope();
    expect(() =>
      createS2G25LiveSourceRevalidator({
        ...s,
        sections: [s.sections[0]!, s.sections[0]!],
      }),
    ).toThrow();
    expect(() =>
      createS2G25LiveSourceRevalidator({
        ...s,
        discovery: { ...s.discovery, references: [] },
      }),
    ).toThrow();
  });
  it("rejects a source SHA that does not match the discovery's original", () => {
    expect(() =>
      createS2G25LiveSourceRevalidator({
        ...scope(),
        sections: [
          {
            sectionId: "SECTION1",
            reference,
            originalSha256: sha("other source"),
          },
        ],
      }),
    ).toThrow();
  });
  it("fails closed when the SQL permission check or object-store retrieval throws", async () => {
    vi.mocked(sourceDiscoveryStillReadable).mockRejectedValue(
      Error("secret SQL"),
    );
    expect(await createS2G25LiveSourceRevalidator(scope())(identity)).toBe(
      false,
    );
    vi.mocked(sourceDiscoveryStillReadable).mockResolvedValue(true);
    const bad = createS2G25LiveSourceRevalidator({
      ...scope(),
      reReadCurrentRawSource: async () => {
        throw Error("secret object store");
      },
    });
    expect(await bad(identity)).toBe(false);
  });
});
