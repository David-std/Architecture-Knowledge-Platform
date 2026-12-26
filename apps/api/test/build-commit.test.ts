import { describe, expect, it } from "vitest";
import { buildCommit } from "../src/build-commit.js";

describe("the revision answers record", () => {
  it("needs no setting: nobody has to name it for answers to work", () => {
    expect(buildCommit({})).toMatch(/^[0-9a-f]{40}$/u);
    expect(buildCommit({ AKP_BUILD_COMMIT_SHA: "a".repeat(40) })).toBe(
      "a".repeat(40),
    );
    expect(() => buildCommit({ AKP_BUILD_COMMIT_SHA: "v0.5.0" })).toThrow();
  });
});
