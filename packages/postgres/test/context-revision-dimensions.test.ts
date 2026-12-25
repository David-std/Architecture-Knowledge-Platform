import { describe, expect, it } from "vitest";
import {
  changedContextRevisionDimensions,
  type ContextRevisionSet,
} from "../src/index.js";

function revisionSet(
  dimensions: Partial<ContextRevisionSet["dimensions"]>,
): ContextRevisionSet {
  return {
    schemaVersion: 1,
    spaceId: "00000000-0000-0000-0000-000000000003",
    vaultId: "00000000-0000-0000-0000-0000000000aa",
    dimensions: dimensions as ContextRevisionSet["dimensions"],
    profile: {
      source: "DEFAULT",
      revisionId: null,
      profileId: "default",
      version: "1",
      hash: "a".repeat(64),
    },
    policy: { source: "KNOWLEDGE_PROFILE_POLICY", revision: "p1" },
  };
}

describe("changed context revision dimensions", () => {
  it("names each dimension whose revision moved", () => {
    const pinned = revisionSet({
      knowledgeGit: { status: "AVAILABLE", revision: "c1" },
      lexical: { status: "AVAILABLE", revision: "l1" },
    });
    const current = revisionSet({
      knowledgeGit: { status: "AVAILABLE", revision: "c2" },
      lexical: { status: "AVAILABLE", revision: "l1" },
    });
    expect(changedContextRevisionDimensions(pinned, current)).toEqual([
      "knowledgeGit",
    ]);
  });

  it("counts a dimension added since the set was pinned as changed", () => {
    const pinned = revisionSet({
      knowledgeGit: { status: "AVAILABLE", revision: "c1" },
    });
    const current = revisionSet({
      knowledgeGit: { status: "AVAILABLE", revision: "c1" },
      community: { status: "AVAILABLE", revision: "t1" },
    });
    expect(changedContextRevisionDimensions(pinned, current)).toEqual([
      "community",
    ]);
  });

  it("compares a stored set without dimensions as empty instead of failing", () => {
    const pinned = {
      knowledgeGit: "c1",
    } as unknown as ContextRevisionSet;
    const current = revisionSet({
      knowledgeGit: { status: "AVAILABLE", revision: "c1" },
    });
    expect(changedContextRevisionDimensions(pinned, current)).toEqual([
      "knowledgeGit",
      "profile",
      "policy",
    ]);
  });
});
