import { describe, expect, it } from "vitest";
import { agentsByOwner } from "./agent-owners";

const agent = (
  id: string,
  ownerUserId: string | null,
  ownerDisplayName: string | null,
  principalKind = "AGENT_PROCESS",
) => ({
  id,
  principalKind,
  ownerUserId,
  ownerEmail: ownerUserId ? `${ownerUserId}@example.test` : null,
  ownerDisplayName,
});

describe("agentsByOwner", () => {
  it("groups each member's agents under that member, owners by name", () => {
    const groups = agentsByOwner([
      agent("a1", "user-b", "Beatriz"),
      agent("a2", "user-a", "Ana"),
      agent("a3", "user-b", "Beatriz"),
      agent("s1", "user-a", "Ana", "SERVICE_ACCOUNT"),
    ]);
    expect(groups.map((group) => group.ownerName)).toEqual(["Ana", "Beatriz"]);
    expect(groups[0]!.agents.map((entry) => entry.id)).toEqual(["a2"]);
    expect(groups[1]!.agents.map((entry) => entry.id)).toEqual(["a1", "a3"]);
  });

  it("keeps an agent whose owner is unknown in its own group", () => {
    const groups = agentsByOwner([agent("a1", null, null)]);
    expect(groups).toEqual([
      expect.objectContaining({
        ownerName: "Sin propietario",
        ownerEmail: null,
      }),
    ]);
  });
});
