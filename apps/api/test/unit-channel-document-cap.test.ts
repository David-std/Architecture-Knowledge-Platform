import { describe, expect, it } from "vitest";
import {
  capUnitsPerDocument,
  resolveMaxUnitsPerDocument,
} from "../src/retrieval/query-knowledge.js";

const rows = (ids: string) => ids.split("").map((id, unit) => ({ id, unit }));

describe("per-document cap on unit channel candidates", () => {
  it("keeps order and only trims to the limit when off", () => {
    expect(capUnitsPerDocument(rows("aaab"), undefined, 3)).toEqual(
      rows("aaab").slice(0, 3),
    );
  });

  it("drops a document's units past the cap so other documents enter", () => {
    const kept = capUnitsPerDocument(rows("aaaaabacd"), 2, 4);
    expect(kept.map((row) => row.id)).toEqual(["a", "a", "b", "c"]);
    expect(kept.map((row) => row.unit)).toEqual([0, 1, 5, 7]);
  });

  it("accepts only integer caps from 1 to 16", () => {
    expect(resolveMaxUnitsPerDocument(undefined, undefined)).toBeUndefined();
    expect(resolveMaxUnitsPerDocument(undefined, "3")).toBe(3);
    expect(resolveMaxUnitsPerDocument(2, "3")).toBe(2);
    for (const bad of ["0", "17", "2.5", "x"])
      expect(resolveMaxUnitsPerDocument(undefined, bad)).toBeUndefined();
  });
});
