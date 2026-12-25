import { describe, expect, it } from "vitest";
import { parseKnowledgeUnits } from "../src/chunking.js";

const artifact = (extract: string) => `# Guide

## Provenance

- Immutable raw object SHA-256: \`abc\`
- Stable source reference: \`source:1\`

## Machine extract

${extract}

## Uncertainty

This draft preserves extracted material and provenance.
`;

const generated = { leading: ["Provenance"], trailing: ["Uncertainty"] };
// The DOCUMENT unit is the whole-document container; section and passage
// units are what retrieval matches.
const bodies = (units: ReturnType<typeof parseKnowledgeUnits>) =>
  units
    .filter((unit) => unit.unitType !== "DOCUMENT")
    .map((unit) => unit.body)
    .join("\n");

describe("generated template sections", () => {
  it("leaves the artifact's provenance and uncertainty out of the units", () => {
    const units = parseKnowledgeUnits(
      "Guide",
      artifact("## Limits\n\nFanout runs at most four peers."),
      { generatedSections: generated },
    );
    expect(bodies(units)).toContain("at most four peers");
    expect(bodies(units)).not.toContain("Immutable raw object");
    expect(bodies(units)).not.toContain("This draft preserves");
    expect(units.some((unit) => unit.unitType === "DOCUMENT")).toBe(true);
  });

  it("keeps a content section with the same heading inside the extract", () => {
    const units = parseKnowledgeUnits(
      "Guide",
      artifact(
        "## Provenance\n\nEvery record keeps its supplier lot number.\n\n## Limits\n\nAt most four peers.",
      ),
      { generatedSections: generated },
    );
    expect(bodies(units)).toContain("supplier lot number");
    expect(bodies(units)).not.toContain("Immutable raw object");
  });

  it("changes nothing without the option", () => {
    const body = artifact("## Limits\n\nAt most four peers.");
    expect(parseKnowledgeUnits("Guide", body).length).toBeGreaterThan(
      parseKnowledgeUnits("Guide", body, { generatedSections: generated })
        .length,
    );
    expect(bodies(parseKnowledgeUnits("Guide", body))).toContain(
      "Immutable raw object",
    );
  });
});
