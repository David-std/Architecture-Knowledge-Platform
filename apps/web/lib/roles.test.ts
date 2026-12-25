import { describe, expect, it } from "vitest";
import {
  ROLE_EFFECT,
  VAULT_ROLES,
  abilities,
  briefAbilities,
  briefActions,
} from "./roles";

describe("role wording", () => {
  it("says what permissions allow and keeps the ones it does not know", () => {
    expect(abilities(["knowledge:read", "knowledge:review"])).toBe(
      "Puede consultar y decidir revisiones.",
    );
    expect(abilities(["something:new"])).toContain("something:new");
    expect(abilities([])).toContain("No puede");
  });

  it("explains every role that can be chosen", () => {
    for (const role of VAULT_ROLES) expect(ROLE_EFFECT[role]).toBeTruthy();
  });

  it("summarises in a fixed order and sends unknown codes to the detail", () => {
    expect(briefAbilities(["admin", "knowledge:read"])).toBe(
      "Consulta y administra",
    );
    expect(briefActions(["knowledge:propose", "workspace:read"])).toBe(
      "Lee y propone",
    );
    expect(briefActions(["future:thing"])).toBe("Ver el detalle");
    expect(briefActions([])).toBe("Nada");
  });
});
