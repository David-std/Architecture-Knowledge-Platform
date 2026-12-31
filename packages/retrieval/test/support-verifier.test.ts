import { describe, expect, it } from "vitest";
import type { SearchHit } from "@akp/contracts";
import {
  quantitativeEvidenceMatches,
  queryAnswerCues,
  verifyDeterministicPassageSupport,
} from "../src/support-verifier.js";

const signal = (query: string, excerpt: string) =>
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
  );
const supported = (query: string, excerpt: string): boolean =>
  signal(query, excerpt).supported;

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

describe("what a model may not confirm against", () => {
  it.each([
    ["How long is the wait?", "It waits 30 seconds and tries again."],
    ["¿Quién aprueba una vuelta atrás?", "La decisión es de la guardia."],
    ["What happened in 2021?", "The service moved to Madrid in 2021."],
  ])("lets it answer %s with %s", (query, passage) => {
    expect(signal(query, passage).exactFactsMatched).toBe(true);
  });

  it.each([
    ["How many days is the wait?", "It waits a while and tries again."],
    ["How much does the plan cost?", "The plan takes 30 days to start."],
    ["What happened in 2021?", "The service moved to Madrid in 2019."],
    ["Who owns FARO-12?", "The platform team owns FARO-13."],
    ["Is the plan free?", "The plan costs 49 dollars."],
  ])("does not let it answer %s with %s", (query, passage) => {
    expect(signal(query, passage).exactFactsMatched).toBe(false);
  });
});

describe("a question that is not a yes or a no", () => {
  it.each([
    "¿En qué ciudad está la oficina?",
    "¿En que ciudad esta la oficina?",
    "¿De quién depende el servicio?",
    "Además del correo, ¿cuál es la otra vía?",
    "In which city is the office?",
    "After the audit, what does the team publish?",
    "The report is a summary of what period?",
    "The key was given by which team?",
  ])("is %s", (query) => {
    expect(queryAnswerCues(query)).not.toContain("YES_NO");
  });

  it.each([
    "¿Exige Orion una revisión?",
    "¿Sabe el equipo que el plan es gratis?",
    "El plan incluye soporte?",
    "Viewing a report requires the agent?",
  ])("is not %s", (query) => {
    expect(queryAnswerCues(query)).toContain("YES_NO");
  });
});

describe("the figure of what is counted", () => {
  it.each([
    ["How many guests came to the dinner?", "It was attended by 2000 guests."],
    [
      "How many square kilometres of forest were lost?",
      "It rose from 415 000 to 587 000 square kilometres.",
    ],
    ["How many bids for the prize were there?", "One of 38 possible bids."],
    ["In what year did it open?", "It opened in 1991, in the north wing."],
  ])("answers %s with %s", (query, passage) => {
    expect(signal(query, passage).exactFactsMatched).toBe(true);
  });

  it("is not a year of its own", () => {
    expect(
      signal("How many guests came?", "The guests came in 2000.")
        .exactFactsMatched,
    ).toBe(false);
  });
});
