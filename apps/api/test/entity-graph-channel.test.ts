import { describe, expect, it } from "vitest";
import { resolveRetrievalPolicy } from "@akp/retrieval";
import {
  DEFAULT_ENTITY_GRAPH_CHANNEL_POLICY,
  entityGraphChannelPolicy,
  interleaveEntityGraphPassageSeeds,
  withEntityGraphDeploymentDefault,
} from "../src/retrieval/entity-graph-channel.js";
import { hybridRetrievalPolicy } from "../src/routes/retrieval-settings.js";

describe("entity graph channel configuration", () => {
  it("is off by default and follows the knowledge base settings", () => {
    expect(resolveRetrievalPolicy({}).channels.ENTITY_GRAPH.enabled).toBe(
      false,
    );
    const policy = resolveRetrievalPolicy(
      hybridRetrievalPolicy({
        hybrid: { entityGraph: true, weights: { entityGraph: 0.7 } },
      }) ?? {},
    );
    expect(policy.channels.ENTITY_GRAPH).toEqual({
      enabled: true,
      weight: 0.7,
    });
  });

  it("is enabled by the deployment flag unless explicitly disabled", () => {
    const env = { AKP_ENTITY_GRAPH_ENABLED: "true" };
    expect(
      resolveRetrievalPolicy(withEntityGraphDeploymentDefault(undefined, env))
        .channels.ENTITY_GRAPH.enabled,
    ).toBe(true);
    const vetoed = withEntityGraphDeploymentDefault(
      { channels: { ENTITY_GRAPH: { enabled: false } } },
      env,
    );
    expect(resolveRetrievalPolicy(vetoed).channels.ENTITY_GRAPH.enabled).toBe(
      false,
    );
    expect(withEntityGraphDeploymentDefault(undefined, {})).toBeUndefined();
  });

  it("reads a bounded passage seed weight", () => {
    expect(
      entityGraphChannelPolicy(
        {},
        { AKP_ENTITY_GRAPH_PASSAGE_SEED_WEIGHT: "0.2" },
      ).passageSeedWeight,
    ).toBe(0.2);
    expect(
      entityGraphChannelPolicy(
        {},
        { AKP_ENTITY_GRAPH_PASSAGE_SEED_WEIGHT: "3" },
      ).passageSeedWeight,
    ).toBe(DEFAULT_ENTITY_GRAPH_CHANNEL_POLICY.passageSeedWeight);
  });

  it("alternates the direct channels so neither crowds out the other", () => {
    const seed = (unitId: string) => ({
      unitId,
      documentId: `d-${unitId}`,
      vaultId: "v",
    });
    expect(
      interleaveEntityGraphPassageSeeds(
        [
          [seed("v1"), seed("both"), seed("v3")],
          [seed("l1"), seed("both"), seed("l3")],
        ],
        4,
      ).map((item) => item.unitId),
    ).toEqual(["v1", "l1", "both", "v3"]);
  });
});
