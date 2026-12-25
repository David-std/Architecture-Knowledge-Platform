import { describe, expect, it } from "vitest";
import { addressFor, baseOfAddress, chosenFirst } from "./chosen-base";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

describe("the chosen base", () => {
  it("goes first, and changes nothing when it is not there", () => {
    const bases = [{ id: A }, { id: B }];
    expect(chosenFirst(bases, B).map(({ id }) => id)).toEqual([B, A]);
    expect(chosenFirst(bases, undefined)).toEqual(bases);
    expect(chosenFirst(bases, "gone")).toEqual(bases);
  });

  it("is the one an address is about", () => {
    expect(baseOfAddress("/graph", A)).toBe(A);
    expect(baseOfAddress(`/knowledge-bases/${B}`, null)).toBe(B);
    expect(baseOfAddress("/graph", "x; path=/")).toBeNull();
    expect(baseOfAddress("/code", null)).toBeNull();
  });

  it("takes the same page to another base", () => {
    expect(addressFor("/admin/team", `?vaultId=${A}&result=X`, B)).toBe(
      `/admin/team?vaultId=${B}`,
    );
    expect(addressFor(`/knowledge-bases/${A}`, "?tab=security", B)).toBe(
      `/knowledge-bases/${B}?tab=security`,
    );
    expect(addressFor("/ask", "", B)).toBeNull();
  });

  it("never leaves something of one base open under another", () => {
    expect(addressFor(`/sessions/${A}`, "", B)).toBe("/");
    expect(addressFor(`/reviews/${A}`, "?result=X", B)).toBe("/reviews");
    expect(addressFor(`/documents/${A}`, "", B)).toBe(`/knowledge-bases/${B}`);
    expect(addressFor("/decisions", `?sessionId=${A}`, B)).toBe(
      `/decisions?vaultId=${B}`,
    );
    expect(addressFor("/reviews", "?grupo=pendientes", B)).toBeNull();
  });
});
