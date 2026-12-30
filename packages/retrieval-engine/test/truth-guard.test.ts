import { expect, it } from "vitest";
import type { Postgres } from "@akp/postgres";
import { captureRetrievalTruth, vectorTruthRef } from "../src/truth-guard.js";

const spaceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const first = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const second = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

it("keeps the order of a channel that brings several bases", async () => {
  const db = {
    pool: { query: async () => ({ rows: [] }) },
  } as unknown as Postgres;
  const truth = await captureRetrievalTruth(
    db,
    { spaceId, vaultIds: [first, second], consistency: "BEST_EFFORT" },
    {},
  );
  const rows = [
    { vault_id: second, unit_id: "best", score: 0.9 },
    { vault_id: first, unit_id: "middle", score: 0.5 },
    { vault_id: second, unit_id: "worst", score: 0.1 },
  ].map((row) => ({
    ...row,
    generation_id: "generation",
    id: row.unit_id,
    unit_type: "PARAGRAPH",
    document_revision: "r",
  }));
  const kept = await truth.filterDerived(rows, {
    derivedStoreKind: "VECTOR",
    ref: vectorTruthRef,
    warningKind: "VECTOR",
    warningId: (row) => row.unit_id,
    telemetryChannel: "vector",
  });
  expect(kept.map((row) => row.unit_id)).toEqual(["best", "middle", "worst"]);
});
