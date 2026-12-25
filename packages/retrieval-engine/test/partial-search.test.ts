import { describe, expect, it } from "vitest";
import { warnsOfPartialSearch } from "../src/index-readiness.js";

describe("a partial search", () => {
  it("is one that a part could not join, not one that found out something", () => {
    for (const missing of [
      "INDEX_REVISION_STALE:vector",
      "VECTOR_GENERATION_UNAVAILABLE:vault",
      "ENTITY_GRAPH_UNAVAILABLE:NOT_BUILT",
      "SOMETHING_NEW",
    ])
      expect(warnsOfPartialSearch(missing), missing).toBe(true);
    for (const notice of [
      "ENTITY_GRAPH_NO_LINKED_ENTITY",
      "ANSWERABILITY_GATE_REJECTED:SUPPORT_NOT_DEMONSTRATED",
      "FLAGGED_SOURCES_EXCLUDED",
      "AGENT_TRUST_FLOOR_APPLIED",
    ])
      expect(warnsOfPartialSearch(notice), notice).toBe(false);
  });
});
