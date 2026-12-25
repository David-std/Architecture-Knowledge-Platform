import { describe, expect, it } from "vitest";
import { recoveryHint } from "../src/recovery-hints.js";

describe("recoveryHint", () => {
  it("tells an agent how to fix a missing knowledge base scope", () => {
    expect(recoveryHint({ code: "VAULT_SCOPE_REQUIRED" })).toContain(
      "akp_list_vaults",
    );
  });

  it("returns nothing for unknown codes, inherited keys and non-objects", () => {
    expect(recoveryHint({ code: "SPACE_ACCESS_DENIED" })).toBeUndefined();
    expect(recoveryHint({ code: "toString" })).toBeUndefined();
    expect(recoveryHint({ code: 7 })).toBeUndefined();
    expect(recoveryHint("VAULT_SCOPE_REQUIRED")).toBeUndefined();
    expect(recoveryHint(null)).toBeUndefined();
  });
});
