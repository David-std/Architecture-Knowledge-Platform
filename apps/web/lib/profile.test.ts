import { describe, expect, it } from "vitest";
import { profileName, withKind, withRelation, type Profile } from "./profile";

const profile: Profile = {
  version: "0.3-compat",
  knowledgeKinds: { rule: { lifecycle: "a" }, concept: { lifecycle: "b" } },
  relationTypes: { uses: { from: ["rule"], to: ["rule"] } },
};

describe("adding to a profile", () => {
  it("writes the name the way profiles write names", () => {
    expect(profileName("  Guía de estilo ")).toBe("guia-de-estilo");
    expect(profileName("2º aviso")).toBe("aviso");
    expect(profileName("¿?")).toBe("");
  });

  it("adds a kind handled like another, in a new version", () => {
    const next = withKind(profile, "Guía", "concept")!;
    expect(next.version).toBe("0.3-compat+1");
    expect(next.knowledgeKinds.guia).toEqual({ lifecycle: "b" });
    expect(withKind(next, "Tabla", "rule")!.version).toBe("0.3-compat+2");
    expect(withKind(profile, "Guía", "rule", ["0.3-compat+1"])!.version).toBe(
      "0.3-compat+2",
    );
    expect(profile.knowledgeKinds).not.toHaveProperty("guia");
  });

  it("takes neither a name in use nor an unknown model", () => {
    expect(withKind(profile, "Rule", "concept")).toBeNull();
    expect(withKind(profile, "Guía", "constructor")).toBeNull();
    expect(withRelation(profile, "uses")).toBeNull();
  });

  it("adds a relation between any two kinds", () => {
    expect(
      withRelation(profile, "Se explica con")!.relationTypes,
    ).toHaveProperty(
      "se_explica_con",
      expect.objectContaining({ from: ["rule", "concept"] }),
    );
  });
});
