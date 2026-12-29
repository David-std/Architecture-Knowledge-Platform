import { describe, expect, it } from "vitest";
import type { SearchHit } from "@akp/contracts";
import {
  quantitativeEvidenceMatches,
  verifyDeterministicPassageSupport,
} from "../src/support-verifier.js";

const supported = (query: string, excerpt: string): boolean =>
  verifyDeterministicPassageSupport(
    {
      documentId: "document",
      unitId: "unit",
      title: "Service notes",
      type: "concept",
      lifecycle: "ACTIVE",
      trust: "HUMAN_REVIEWED",
      excerpt,
      score: 1,
      unitType: "PARAGRAPH",
      structuralOrder: 1,
      headingPath: ["Service notes"],
      document: {
        title: "Service notes",
        path: "notes.md",
        externalId: null,
        aliases: [],
      },
    } as unknown as SearchHit,
    query,
  ).supported;

describe("a quantity in a passage", () => {
  it.each([
    "The plan costs **$49** a year.",
    "It waits (30 seconds) and tries again.",
    "It gives up after 30s.",
    "It needs 512MB of memory.",
    "Cuesta US$49 al año.",
    "Cuesta S/20.",
    "About ~200 people use it.",
    "|42|",
    "1.200,50 euros",
  ])("is seen in %s", (passage) => {
    expect(quantitativeEvidenceMatches(passage, "how much?")).toBe(true);
  });

  it.each([
    "See ADR-12.",
    "The v2 interface.",
    "Faro-6 opens.",
    "The 3rd attempt.",
    "La 2ª vez.",
    "The field id_12.",
  ])("is not the number of a name, as in %s", (passage) => {
    expect(quantitativeEvidenceMatches(passage, "how much?")).toBe(false);
  });

  it("answers a question when it is in bold", () => {
    expect(
      supported(
        "How many seconds does it wait to retry?",
        "It retries after **30** seconds.",
      ),
    ).toBe(true);
  });
});

describe("words that only start alike", () => {
  it.each([
    ["What is the limit of messages?", "The limit is 5 invoices per month."],
    [
      "What does the report show each year?",
      "A report of another team is hidden.",
    ],
  ])("do not confirm: %s", (query, passage) => {
    expect(supported(query, passage)).toBe(false);
  });

  it("still count as one word in their own forms", () => {
    expect(
      supported(
        "¿Cuánto cuestan los planes por mes?",
        "El plan cuesta 20 euros mensuales.",
      ),
    ).toBe(true);
  });
});
