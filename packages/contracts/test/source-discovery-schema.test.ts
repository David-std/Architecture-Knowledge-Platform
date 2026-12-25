import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { SourceDiscovery, SourcePassageReference } from "../src/index.js";

const portable = JSON.parse(
  readFileSync(
    new URL("../../../contracts/context-packet.schema.json", import.meta.url),
    "utf8",
  ),
) as {
  $defs: {
    SourceDiscovery: unknown;
    FullContextPacket: {
      properties: Record<string, unknown>;
      required: string[];
    };
  };
};

describe("portable SOURCE discovery contract", () => {
  it("matches the runtime type and remains optional in full packets", () => {
    const runtime = z.toJSONSchema(SourceDiscovery);
    delete runtime.$schema;
    expect(portable.$defs.SourceDiscovery).toEqual(runtime);
    expect(portable.$defs.FullContextPacket.required).not.toContain(
      "sourceDiscovery",
    );
    expect(portable.$defs.FullContextPacket.properties.sourceDiscovery).toEqual(
      {
        $ref: "#/$defs/SourceDiscovery",
      },
    );
  });

  it("retains byte-free references and refuses invented admission authority", () => {
    const reference = z.toJSONSchema(SourcePassageReference);
    expect(reference.additionalProperties).toBe(false);
    expect(reference.properties).not.toHaveProperty("body");
    expect(reference.properties).not.toHaveProperty("sourceText");
    expect(
      SourceDiscovery.safeParse({
        candidateOnly: true,
        status: "SEARCHED",
        references: [],
      }).success,
    ).toBe(true);
    expect(
      SourceDiscovery.safeParse({
        candidateOnly: true,
        status: "SEARCHED",
        references: [],
        admitted: true,
      }).success,
    ).toBe(false);
  });
});
