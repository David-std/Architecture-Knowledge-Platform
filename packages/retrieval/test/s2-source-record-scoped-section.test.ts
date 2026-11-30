import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  selectS2OriginalRecordSection,
  S2_SOURCE_RECORD_SCOPED_PROFILE,
} from "../src/s2-source-record-scoped-section.js";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const scopeId = "authorized-test-space";
const doc = [
  "# Synthetic project policy",
  "An introduction and a code mentioned here is not binding.",
  "",
  "## OPS-04 — Shutdown controls",
  "OPS-04 records audit/logs/ops-04-decision.json.",
  "### Extra details",
  "OPS-04 requires a verified actor.",
  "",
  "## OPS-05 — Emergency controls",
  "OPS-05 records audit/logs/ops-05-decision.json.",
  "OPS-05 has a distinct reviewer.",
  "",
  "## OPS-06 — Rollout controls",
  "OPS-06 records audit/logs/ops-06-decision.json.",
  "",
].join("\n");
const source = (text = doc, documentId = "source-A", revision = "rev1") => ({
  scopeId,
  documentId,
  revision,
  originalText: text,
  sourceSha256: sha(text),
});
const select = (question: string, originals = [source()]) =>
  selectS2OriginalRecordSection({
    question,
    scopeId,
    authorizedOriginals: originals,
  });

describe("G32 exact record/source original section (evaluation only)", () => {
  it("returns only the requested record's SHA-bound original slice, not a neighbor", () => {
    const out = select(
      "For OPS-05, which exact audit artifact path is required?",
    );
    expect(out).toMatchObject({
      profile: S2_SOURCE_RECORD_SCOPED_PROFILE,
      status: "EXACT_RECORD_SECTION_CANDIDATE",
      questionExplicitRecordKey: "OPS-05",
      candidateOnly: true,
      evidenceAdmitted: false,
      postInferenceSourceRevalidationPerformed: false,
      productionEnabled: false,
    });
    expect(out.candidate?.text).toContain("ops-05-decision.json");
    expect(out.candidate?.text).not.toContain("ops-04-decision.json");
    expect(out.candidate?.text).not.toContain("ops-06-decision.json");
    expect(out.candidate?.recordKey).toBe("OPS-05");
    expect(out.candidate!.text).toBe(
      doc.slice(out.candidate!.startUtf16, out.candidate!.endUtf16),
    );
    expect(out.candidate!.originalBound).toBe(true);
  });
  it("preserves child headings but excludes same-level successor headings", () => {
    const out = select("OPS-04's recorded requirement?");
    expect(out.candidate?.text).toContain("### Extra details");
    expect(out.candidate?.text).toContain("verified actor");
    expect(out.candidate?.text).not.toContain("OPS-05 —");
  });
  it("rejects the selection when the question specifies two different record headings", () => {
    const out = select("Compare OPS-04 and OPS-05 audit paths.");
    expect(out.status).toBe("MULTIPLE_EXPLICIT_RECORDS_REVIEW_REQUIRED");
    expect(out.candidate).toBeNull();
  });
  it("does not confuse a prefix or suffix identifier with a named record", () => {
    expect(select("What does OPS-050 require?").status).toBe(
      "NO_EXPLICIT_MATCHING_RECORD",
    );
    expect(
      select("What do the policy introductions require?").candidate,
    ).toBeNull();
  });
  it("does not merge same-key headings from different authorized original sources", () => {
    const other = "## OPS-05 — Another owner\nOPS-05 path is different.\n";
    const out = select("For OPS-05, what is the path?", [
      source(),
      source(other, "different-source", "rev2"),
    ]);
    expect(out.status).toBe("AMBIGUOUS_AUTHORIZED_ORIGINALS_REVIEW_REQUIRED");
    expect(out.candidate).toBeNull();
  });
  it("ignores false headings inside fenced code blocks", () => {
    const text = [
      "# Quoted example",
      "~~~md",
      "## TEST-88 — forged header",
      "TEST-88 claims forged content",
      "~~~",
      "## TEST-89 — real header",
      "TEST-89 is a verified original passage.",
      "",
    ].join("\n");
    expect(select("What is TEST-88?", [source(text)]).candidate).toBeNull();
    expect(
      select("What is TEST-89?", [source(text)]).candidate!.text,
    ).toContain("verified original passage");
  });
  it("does not treat a fenced-code language marker as a closing fence", () => {
    const text = [
      "~~~md",
      "## SPOOF-12 — first false heading",
      "~~~t",
      "## SPOOF-13 — second false heading",
      "~~~",
      "## REAL-14 — authorized literal header",
      "REAL-14 is the original record.",
    ].join("\n");
    expect(select("SPOOF-13", [source(text)]).candidate).toBeNull();
    expect(select("REAL-14", [source(text)]).candidate?.text).toContain(
      "original record",
    );
  });
  it("fails closed if the verified original text or SHA is changed", () => {
    expect(() =>
      select("OPS-05?", [{ ...source(), sourceSha256: sha("tampered") }]),
    ).toThrow("S2_RECORD_SCOPED_ORIGINAL_CUSTODY_INVALID");
    expect(() =>
      select("OPS-05?", [{ ...source(), originalText: doc + "*" }]),
    ).toThrow("S2_RECORD_SCOPED_ORIGINAL_CUSTODY_INVALID");
    expect(() =>
      select("OPS-05?", [{ ...source(), scopeId: "other-vault" }]),
    ).toThrow("S2_RECORD_SCOPED_ORIGINAL_CUSTODY_INVALID");
    expect(() => select("OPS-05?", [source(), source()])).toThrow(
      "S2_RECORD_SCOPED_DUPLICATE_ORIGINAL",
    );
  });
  it("preserves UTF-16 emoji boundaries and refuses ill-formed original Unicode", () => {
    const text = "## RES-09 — 🛡️ Acción\nRES-09 stores audit/🛡️/res-09.json.\n";
    const out = select("¿Cuál es la ruta RES-09?", [source(text)]);
    expect(out.candidate?.text).toBe(text);
    expect(out.candidate?.endUtf16).toBe(text.length);
    expect(() => select("RES-09", [source(text + "\ud800")])).toThrow(
      "S2_RECORD_SCOPED_ORIGINAL_CUSTODY_INVALID",
    );
  });
  it("holds long sections rather than truncating a witness or crossing into another record", () => {
    const text =
      "## LIMIT-14 — Too much\n" +
      "a".repeat(12_010) +
      "\n## LIMIT-15 — Another rule\nOther rule.\n";
    const out = select("What is LIMIT-14?", [source(text)]);
    expect(out.status).toBe("MATCHING_SECTION_EXCEEDS_BUDGET");
    expect(out.candidate).toBeNull();
  });
});
