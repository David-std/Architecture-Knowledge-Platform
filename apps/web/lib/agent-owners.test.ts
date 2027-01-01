import { describe, expect, it } from "vitest";
import { latestOfEach, agentsByOwner } from "./agent-owners";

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

describe("an assistant that signed in several times", () => {
  it("is one, with its latest entry, for each person and base", () => {
    const agent = (
      ownerUserId: string,
      vaultId: string,
      principalName: string,
      createdAt: string,
    ) => ({ ownerUserId, vaultId, principalName, createdAt });
    const { latest, earlier } = latestOfEach([
      agent("ana", "one", "Helper", "2026-01-01"),
      agent("ana", "one", "Helper", "2026-01-03"),
      agent("ana", "two", "Helper", "2026-01-02"),
      agent("beto", "one", "Helper", "2026-01-01"),
    ]);
    expect(latest.map(({ createdAt }) => createdAt)).toEqual([
      "2026-01-03",
      "2026-01-02",
      "2026-01-01",
    ]);
    expect(earlier).toEqual([agent("ana", "one", "Helper", "2026-01-01")]);
  });
});
