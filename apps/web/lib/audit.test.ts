import { describe, expect, it } from "vitest";
import { auditAction, auditResource } from "./audit";

describe("audit wording", () => {
  it("names known actions and never hides an unknown one", () => {
    expect(auditAction("team.credential.revoke")).toBe("Revocó una credencial");
    expect(auditAction("future.action")).toContain("future.action");
  });

  it("links only resources with a page of their own", () => {
    const id = "00000000-0000-0000-0000-000000000001";
    expect(auditResource("review", id)).toBe(`/reviews/${id}`);
    expect(auditResource("review", "../admin")).toBeNull();
    expect(auditResource("principal", id)).toBeNull();
  });
});
