import { describe, expect, it } from "vitest";
import { organizationResult } from "./organizations";

describe("results about organizations", () => {
  it("tells apart what was done from what was refused", () => {
    expect(organizationResult(undefined)).toBeNull();
    expect(organizationResult("SPACE_CREATED")?.tone).toBe("ok");
    expect(organizationResult("ORGANIZATION_LAST_OWNER")).toEqual({
      tone: "critical",
      text: "Es el único propietario. Nombra antes a otra persona.",
    });
    expect(organizationResult("constructor")).toEqual({
      tone: "critical",
      text: "No se pudo completar (constructor).",
    });
  });
});
